/* ============================================================================
 * map3d-terrain.js — the 3D terrain view (MapLibre GL JS) of the DetectLab map
 * ----------------------------------------------------------------------------
 * WHAT IT IS
 *   A second renderer for the SAME map. It is opened with the “3D” button this
 *   file adds to the map, and it drapes EVERY layer the 2D Leaflet map is
 *   showing over real elevation (raster DEM):
 *
 *   base map ▸ every 2D layer in its pane order ▸ vectors ▸
 *   markers/labels/clusters ▸ heatmaps ▸ image overlays
 *
 *   Nothing is re-defined here. Two shared sources feed the deck:
 *
 *     • js/map3d-mirror.js — reads the LIVE 2D map and translates each layer
 *       into a renderer-independent descriptor (raster tiles, GeoJSON, marker
 *       symbols, cluster/heat specs, image-overlay corners). A layer that is
 *       on the 2D map is therefore never missing from 3D: vectors, markers,
 *       clusters, heatmaps, plugin layers and runtime layers included.
 *     • js/layer-registry.js — the service facts (URLs, LAYERS/FORMAT/VERSION,
 *       CRS, CORS/proxy policy, titles, zoom windows) used by the 2D view, by
 *       the tile proxy and as the fallback route for a registry layer the
 *       mirror could not translate (per-tile LiDAR builders, CORONA decks).
 *
 * HOW IT STAYS IN SYNC WITH 2D (no duplicated state anywhere)
 *   • camera   – centre/zoom/bearing are read from the Leaflet map on open and
 *                written back on close, so both views show the same place.
 *   • layers   – the deck is the mirror of the live Leaflet map. Toggling a
 *                switch, adding a marker, drawing a track, switching the
 *                basemap or loading a plugin layer changes the 2D map and the
 *                3D deck follows (layeradd/layerremove + panel events + a
 *                signature poll as the safety net).
 *   • opacity  – read from the live layer (the same slider that drives 2D).
 *   • order    – the 2D pane z-index of every layer is the 3D z-order, so the
 *                stack matches the 2D map pixel for pixel.
 *   • popups   – the popup/tooltip HTML bound in Leaflet is what a click in 3D
 *                opens, and the same feature it belongs to.
 *
 * WHAT LOADS WHEN
 *   Nothing but this file, the mirror and the registry are parsed with the
 *   page. MapLibre GL JS + CSS and, above all, the paint of a layer happen
 *   only when the user opens 3D / switches that layer on. Closing 3D removes
 *   every MapLibre object again (the Leaflet map underneath is never touched).
 *
 * CONFIGURATION (no code edit needed)
 *   window.DETECTLAB_MAP3D = { terrain: { provider: 'maptiler', key: '…' }, … }
 *   See MAP3D_DEFAULT in js/layer-registry.js and MAP_3D_TERRAIN.md.
 *
 * Exposes window.DetectLabMap3D:
 *   .open() .close() .toggle() .isOpen() .getMap() .syncLayers()
 *   .setExaggeration(v) .setPitch(v) .setBearing(v) .resetView()
 *   .status()  → per-layer 3D status (used by /api/map3d/status and the tests)
 *   .report()  → console table of what is drawn, how, and why
 *
 * HISTORICAL MAPS MOVED IN 2D
 *   js/hist-shift.js remembers a per-pane offset in projected metres. The deck
 *   applies it here: rasters through a shifted dl2d:// tile (composed from the
 *   neighbours the offset covers) and image overlays through their four
 *   corners, so “move the historical map” holds in both views.
 * ========================================================================== */
(function (root, document) {
    'use strict';

    if (!root || !document) return;

    var REGISTRY = root.DetectLabLayers;
    if (!REGISTRY) {
        console.error('[Map3D] js/layer-registry.js must load before js/map3d-terrain.js');
        return;
    }
    var MIRROR = root.DetectLabMirror;
    if (!MIRROR) {
        console.error('[Map3D] js/map3d-mirror.js must load before js/map3d-terrain.js');
        return;
    }

    var CONFIG = REGISTRY.config();
    var MAPLIBRE = null;                 /* resolved constructor namespace */
    var sdkPromise = null;
    var openGeneration = 0;
    var map = null;
    var surface = null;
    var veil = null;
    var bar = null;
    /* The Animation window over the 3D view (built lazily by the camera
     * button in the bar; see ensureAnimationWindow below). */
    var animWindow = null;
    var animFold = null;
    var animUI = null;
    var animLoading = null;
    /* Feather-style glyph drawn inline: a video camera for the bar button. */
    var CAMERA_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>';
    var toggleGroup = null;
    var toggleBtn = null;
    var refreshBtn = null;
    var refreshIcon = null;
    var refreshCount = null;
    var refreshStatus = null;
    var refreshJob = null;
    var refreshStatusTimer = null;

    /* ── the LiDAR archive's own layer (js/lidar-source.js) ─────────────────
     * ONE source, from ONE configuration (the archive header decides the zoom
     * range and the bounds): the terrain drapes the deck on it and the
     * hillshade layer that sits above the basemap and below the labels reads
     * the very same tiles — so every tile is fetched once, not twice. The
     * white underbase is what a 0 % basemap leaves on the sphere. */
    var LIDAR_TERRAIN_SOURCE = 'm3d-lidar-dem';
    var LIDAR_SHADE_LAYER = 'm3d-lidar-hillshade';
    var UNDERBASE_LAYER = 'm3d-underbase';
    var BASEMAP_VEIL_LAYER = 'm3d-basemap-veil';
    var LIDAR_DEFAULT_ALPHA = 0.6;

    var state = {
        open: false,
        /* A map the landmarks three.js renderer drew on, kept alive across
         * close (see close()): destroying its canvas stalls the page. */
        parked: false,
        engine: 'maplibre',
        exaggeration: CONFIG.terrain.exaggeration,
        proxyHosts: {},                  /* host → true when it must be proxied */
        directHosts: {},                 /* host → true when CORS is confirmed  */
        loadedSources: {},
        status: {},                      /* layerId → { state, mode, reason } */
        mirror: { items: [], signature: '', unsupported: [] },
        rendered: {},                    /* deck id → rendered entry            */
        bound: {},                       /* deck id → interaction handlers bound */
        images: {},                      /* icon url → registered MapLibre image */
        blankWarned: {},                 /* proxy URL → already reported blank */
        renderedTiles: 0,                /* tiles drawn by a 2D layer itself */
        /* What the deck already has: re-uploading or reloading any of it on the
         * next sync is what made 3D crawl (§6 of MAP_3D_TERRAIN.md). */
        sourceData: {},                  /* sourceId → the GeoJSON already uploaded */
        sourceTiles: {},                 /* sourceId → the tile template already loaded */
        blendCache: {},                  /* url → repainted tile (bitmap or bytes)  */
        blendWarned: false,              /* the repaint failure was already reported */
        /* Finished tiles of layers that draw themselves (Iconem's terrain-viewer:
         * lib/tile-result-cache.ts). dl2d:// URL → an ImageBitmap of our own. */
        renderCache: { entries: new Map(), bytes: 0, hits: 0, misses: 0 },
        /* Historical maps moved in 2D (js/hist-shift.js): a shifted tile is
         * composed from its neighbours, and the result is kept here under the
         * offset-carrying dl2d:// URL so a pan back costs no repaint. */
        shiftCache: {},                  /* dl2d url (with ?hs=…) → composed bytes */
        shiftedTiles: 0,                 /* tiles composed for a 2D offset         */
        cappedSeen: {},                  /* deck-budget lines already reported     */
        retintedTiles: 0,                /* tiles repainted for a CSS blend mode   */
        /* ── LiDAR focus (js/lidar-3d-focus.js) ──────────────────────────────
         * The LiDAR layers the user chose may be draped in 3D — every one of
         * them, either entirely (scope 'full') or only inside the 1 km disc
         * that was picked and prefetched for them (scope 'disc').
         * state.focus is that decision, state.lidarOff means “the user removed
         * LiDAR from 3D”, and state.primed is the tile cache the prefetch
         * filled (see prefetchTiles below). */
        focus: null,                     /* { scope, layers[], mask?, bounds?, plan? } */
        lidarOff: false,                 /* LiDAR deliberately not drawn in 3D     */
        lidarNotes: [],                  /* what had to be left out, and why       */
        focusWarned: null,                /* the focus-not-drawn reason already reported */
        primed: {},                      /* url → raw bytes the prefetch downloaded */
        primedOut: {},                   /* url → { sig, data } after blend + clip  */
        primedLayer: {},                 /* url → the layer key it was prepared for */
        primedOrder: [],                 /* FIFO eviction order                     */
        primedBytes: 0,
        primedHits: 0,
        prefetching: false,
        prefetchCount: 0,
        /* The entry gate: an async function the LiDAR focus installs so that
         * pressing “3D” on a map with a LiDAR layer on can ask first. */
        entryGate: null,
        gateRunning: null,
        pendingImages: {},
        supported: {},                   /* resolved host policy cache           */
        lastSync: 0,
        /* Passes of syncLayers() that ran to the end: the Animation tool waits
         * for the next one after it changes what the 2D map shows (the
         * satellite period), so a frame is not captured on the old tiles. */
        syncCount: 0,
        /* The Animation tool holds the camera's target height while it flies
         * between keyframes: the idle settle below must not re-anchor it. */
        cameraHold: false,
        syncTimer: null,
        healthTimers: [],
        pollTimer: null,
        protocols: false,                /* dl2d:// + dl3d:// registered         */
        errors: [],
        failed: false,                   /* last open() ended in an error        */
        safeMode: false,                 /* first GL context was refused         */
        contextLost: false,              /* GPU context reclaimed by the system  */
        resumeWatched: false,            /* visibilitychange/pageshow wired once */
        lastError: '',                   /* exact message, for the user to quote */
        probe: null,                     /* memoised webglProbe() result         */
        dem: null,                       /* the DEM provider this session uses   */
        deckMoves: 0,                    /* moveLayer calls of the last sync     */
        /* ── LiDAR layer ────────────────────────────────────────────────────
         * The LiDAR archive's hillshade is laid over the basemap; it is this
         * view's own state and the 2D map is never told about it.
         * The projection is fixed Mercator, exactly like terrain-viewer's
         * 3D mode (`projection={viewMode === "globe" ? "globe" : "mercator"}`,
         * globe being a separate view mode there): the globe projection is
         * what the crashed sessions had in common — its transform breaks
         * the landmarks three.js layers and churns the terrain render-to-
         * texture — so this view no longer offers it at all. */
        lidarOn: true,                   /* the LiDAR hillshade layer            */
        lidarAlpha: LIDAR_DEFAULT_ALPHA, /* its opacity (alpha of the colours)   */
        basemapAlpha: 1,                 /* the basemap's opacity, 3D only       */
        lidar: null,                     /* { ready, error, missingTiles }       */
        lidarPaintKey: null,             /* what the hillshade layer was last set to */
        lidarShape: null,                /* the shape (scalar / array) it was built with */
        hillshade: null,                 /* the Hillshade row's settings, when the row draws LiDAR */
        lidarNotice: null                /* the LiDAR message already shown      */
    };

    function isMobile() {
        try {
            return (root.matchMedia && root.matchMedia('(max-width: 768px)').matches) ||
                (navigator && navigator.maxTouchPoints > 1);
        } catch (e) { return false; }
    }

    var desktopHint = null;
    var desktopHintTimer = null;

    function hideDesktopHint() {
        if (desktopHintTimer) root.clearTimeout(desktopHintTimer);
        desktopHintTimer = null;
        if (desktopHint) desktopHint.remove();
        desktopHint = null;
    }

    function showDesktopHint() {
        hideDesktopHint();
        // Device detection, not viewport width: a narrow desktop window is
        // still desktop, while iPadOS can advertise a desktop user agent.
        var nav = root.navigator || {};
        if ((nav.userAgentData && nav.userAgentData.mobile) ||
            /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent || '') ||
            (/Mac/i.test(nav.platform || '') && nav.maxTouchPoints > 1) ||
            (root.matchMedia && root.matchMedia('(pointer: coarse)').matches)) return;
        desktopHint = document.createElement('div');
        desktopHint.id = 'm3d-desktop-hint';
        desktopHint.setAttribute('role', 'status');
        desktopHint.setAttribute('aria-live', 'polite');
        desktopHint.style.cssText = 'position:fixed;left:50%;top:100px;transform:translateX(-50%);z-index:10000;padding:12px 20px;border-radius:12px;background:rgba(20,27,38,.94);color:#fff;font:600 15px/1.4 system-ui,sans-serif;box-shadow:0 4px 20px #0004;pointer-events:none;white-space:nowrap';
        desktopHint.textContent = lang() === 'ro' ? 'Foloseste CTRL + Click' : 'Use CTRL +Click';
        document.body.appendChild(desktopHint);
        desktopHintTimer = root.setTimeout(hideDesktopHint, 6000);
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  MOBILE / WEBGL CAPABILITY
     * -----------------------------------------------------------------------
     *  WHY THIS BLOCK EXISTS — the mobile “3D flashes and snaps back to 2D”
     *  bug, root-caused against the vendored MapLibre GL 5.24.0:
     *
     *    new maplibregl.Map(...) creates its WebGL2 context inside the
     *    constructor and THROWS SYNCHRONOUSLY when the context cannot be
     *    allocated:
     *
     *        i = canvas.getContext("webgl2", e) || canvas.getContext("webgl", e)
     *        if (!i) throw new Error("Failed to initialize WebGL")
     *
     *  On iOS Safari that happens on real hardware. The context used to be
     *  requested at the full devicePixelRatio (3 on a Face-ID iPhone →
     *  ~1170×2532 ≈ 3 Mpx) with powerPreference 'high-performance', after the
     *  page already holds every Leaflet tile image; WebKit refuses the
     *  allocation and returns null. Desktop GPUs never hit that ceiling, which
     *  is why the same build worked on a laptop and failed on a phone.
     *
     *  The throw landed in open()'s catch, which removed `body.is-3d` — and
     *  that class is what makes #map3d-surface display at all. So the surface
     *  containing the error message was hidden by the very code trying to show
     *  it: all the user ever saw was the dark rectangle flash once and vanish.
     *
     *  Three changes, in order of importance:
     *    1. ask for a small, low-power context from the FIRST call (§deviceProfile);
     *    2. probe WebGL before spending 1 MB on the SDK, and retry in a
     *       stripped-down “safe mode” if the first context is refused (§open);
     *    3. keep the surface — and the message — on screen when 3D fails (§fail3D).
     * ═══════════════════════════════════════════════════════════════════════ */
    function perf() { return REGISTRY.config().perf || {}; }

    /** Everything the MapLibre constructor must do differently on a phone. */
    function deviceProfile() {
        var p = perf();
        if (!isMobile()) {
            return {
                mobile: false,
                pixelRatio: null,            /* null → let MapLibre read devicePixelRatio */
                maxTileCacheSize: p.maxTileCacheSize || 320,
                maxCanvasSize: null,         /* null → MapLibre's own 4096² ceiling */
                canvasContextAttributes: {
                    antialias: true,
                    powerPreference: 'high-performance',
                    failIfMajorPerformanceCaveat: false,
                    preserveDrawingBuffer: false
                }
            };
        }
        return {
            mobile: true,
            /* Passed INTO the constructor rather than applied afterwards with
             * setPixelRatio(): the first GL context is then created small
             * instead of being created at ×3 and shrunk once it already exists
             * — by which point WebKit has already said no. */
            pixelRatio: p.mobilePixelRatio || 1,
            /* 64 tiles was enough for a 2D-sized deck, not for a pitched disc:
             * at z17+ the visible set (parents, children, the raster and the
             * DEM around it) is well over a hundred, so the cache evicted
             * tiles the user was looking at and every pinch re-requested them
             * through dl2d://. 160 keeps a prepared disc resident while still
             * well under the desktop's 320. */
            maxTileCacheSize: Math.max(MOBILE_TILE_CACHE, Number(p.mobileMaxTileCacheSize) || 0),
            maxCanvasSize: (p.mobileMaxCanvas && p.mobileMaxCanvas.length === 2)
                ? p.mobileMaxCanvas : [2048, 2048],
            canvasContextAttributes: {
                antialias: false,            /* 4× MSAA quadruples the colour buffer */
                powerPreference: 'low-power',
                failIfMajorPerformanceCaveat: false,
                preserveDrawingBuffer: false
            }
        };
    }

    /** Free a probe context so it does not eat the browser's context budget. */
    function releaseGl(gl) {
        try {
            var ext = gl.getExtension('WEBGL_lose_context') || gl.getExtension('WEBKIT_lose_context');
            if (ext && ext.loseContext) ext.loseContext();
        } catch (e) { /* a leaked probe is a nuisance, never a failure */ }
    }

    /**
     * Does this browser do WebGL at all, and which flavour? A throwaway 32×32
     * canvas: creating it costs nothing, and releasing it keeps it out of the
     * handful of contexts WebKit allows at once — a leaked probe context could
     * itself be the reason the real one is refused.
     */
    function webglProbe(force) {
        /* Memoised: status() call this on every repaint. open()
         * passes force=true because a device that refused a context minutes
         * ago may well grant one now. */
        if (!force && state.probe) return state.probe;
        var result = { webgl2: false, webgl: false, error: '' };
        try {
            var canvas = document.createElement('canvas');
            canvas.width = 32;
            canvas.height = 32;
            var attrs = { antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: false };
            var gl = null;
            try { gl = canvas.getContext('webgl2', attrs); } catch (e) { gl = null; }
            if (gl) { result.webgl2 = true; releaseGl(gl); state.probe = result; return result; }
            try {
                gl = canvas.getContext('webgl', attrs) || canvas.getContext('experimental-webgl', attrs);
            } catch (e) { gl = null; }
            if (gl) { result.webgl = true; releaseGl(gl); state.probe = result; return result; }
            result.error = 'canvas.getContext("webgl2"/"webgl") returned null';
            state.probe = result;
            return result;
        } catch (e) {
            result.error = String((e && e.message) || e);
            state.probe = result;
            return result;
        }
    }

    /* The registry's `perf.mobileMaxTileCacheSize` default (64) predates the
     * LiDAR disc: it was sized for a phone-sized 2D deck. A pitched 3D view
     * over a 1 km disc at z17 shows well over a hundred tiles — parents,
     * children, the raster and the DEM — and at 64 MapLibre evicted tiles the
     * user was looking at, so every pinch re-requested them through dl2d://.
     * The profile raises it; a deployment may still ask for more. */
    var MOBILE_TILE_CACHE = 160;

    /* window._currentLang is a FUNCTION installed by js/translations.js; reading
     * it as a string (which this used to do) silently landed on COPY.en, so the
     * Romanian copy below was unreachable. */
    function lang() {
        try {
            if (typeof root._currentLang === 'function') {
                var value = root._currentLang();
                if (typeof value === 'string' && /^(ro|en)/i.test(value)) return /^en/i.test(value) ? 'en' : 'ro';
            } else if (typeof root._currentLang === 'string' && /^(ro|en)/i.test(root._currentLang)) {
                return /^en/i.test(root._currentLang) ? 'en' : 'ro';
            }
            var l = document.documentElement && document.documentElement.lang;
            return /^en/i.test(l || '') ? 'en' : 'ro';
        } catch (e) { return 'ro'; }
    }

    var COPY = {
        ro: {
            button: '3D',
            buttonOn: '2D',
            buttonTitle: 'Vezi harta în 3D, cu relief (teren DEM)',
            buttonTitleOn: 'Întoarce-te la harta 2D',
            refreshTitle: 'Încarcă tile-urile active pe o rază de 1 km în jurul centrului 3D',
            refreshProgress: 'Se încarcă tile-uri: {done}/{total}',
            refreshStopping: 'Se oprește pregătirea tile-urilor: {done}/{total}',
            refreshDone: 'Tile-uri pregătite: {prepared}/{total}; eșuate: {failed}',
            refreshStopped: 'Pregătire oprită: {prepared} pregătite, {failed} eșuate din {total}',
            refreshNoLayers: 'Nu există tile-uri raster non-LiDAR active în zona aceasta',
            refreshUnavailable: 'Centrul hărții 3D nu este disponibil',
            refreshBusy: 'O altă pregătire de tile-uri este deja în curs',
            refreshStop: 'Oprește pregătirea tile-urilor',
            title: 'Vedere 3D',
            loading: 'Se încarcă vederea 3D…',
            loadingDetail: 'Se descarcă MapLibre GL și modelul de elevație.',
            failed: 'Vederea 3D nu a putut porni.',
            failedDetail: 'Biblioteca 3D nu s-a putut încărca. Harta 2D funcționează în continuare.',
            retry: 'Încearcă din nou',
            back: 'Înapoi la 2D',
            noWebgl: 'Acest dispozitiv nu poate afișa harta 3D',
            noWebglDetail: 'Safari nu a putut crea un context WebGL — de obicei memoria este ocupată de harta 2D. Închide alte file sau reîncarcă pagina și încearcă din nou.',
            contextLost: 'Contextul 3D a fost pierdut',
            contextLostDetail: 'Sistemul a eliberat memoria grafică (aplicatia a trecut în fundal sau memoria era plină). Reluăm desenarea.',
            safeMode: 'mod avansat (calitate redusă)',
            pitch: 'Înclinare',
            bearing: 'Rotație',
            exaggeration: 'Exagerare relief',
            reset: 'Resetează',
            resetTitle: 'Reia poziția și unghiul hărții 2D',
            layers: 'Straturi în 3D',
            statusIdle: 'Se pregătesc straturile…',
            noLayers: 'Niciun strat activ. Pornește straturi din panoul Hărți.',
            viaProxy: 'prin proxy',
            direct: 'direct',
            perTile: 'pe tile (bbox)',
            unsupported: 'fără echivalent 3D',
            terrainOff: 'Modelul de elevație nu s-a putut încărca',
            mirrored: 'oglindite din harta 2D',
            base: 'hartă de bază',
            attribution: 'Surse',
            globe: 'Globă',
            globeTitle: 'Comută între glob și harta plată',
            animation: 'Animație',
            animationCollapse: 'Micșorează fereastra',
            animationExpand: 'Extinde fereastra',
            lidar: 'LiDAR',
            lidarTitle: 'Opacitatea reliefului LiDAR (deasupra hărții de bază)',
            baseOpacity: 'Bază',
            baseOpacityTitle: 'Opacitatea hărții de bază (0 % = alb)',
            lidarFailed: 'Arhiva LiDAR nu a putut fi citită',
            lidarCredits: 'Relief LiDAR — {n} seturi de date (lista completă: butonul info)',
            dismiss: 'Închide'
        },
        en: {
            button: '3D',
            buttonOn: '2D',
            buttonTitle: 'View the map in 3D, draped over terrain (DEM)',
            buttonTitleOn: 'Back to the 2D map',
            refreshTitle: 'Load active tiles within 1 km of the current 3D center',
            refreshProgress: 'Loading tiles: {done}/{total}',
            refreshStopping: 'Stopping tile preparation: {done}/{total}',
            refreshDone: 'Tiles ready: {prepared}/{total}; failed: {failed}',
            refreshStopped: 'Preparation stopped: {prepared} ready, {failed} failed of {total}',
            refreshNoLayers: 'No active non-LiDAR raster tiles cover this area',
            refreshUnavailable: 'The 3D map center is unavailable',
            refreshBusy: 'Another tile preparation is already running',
            refreshStop: 'Stop tile preparation',
            title: '3D view',
            loading: 'Loading the 3D view…',
            loadingDetail: 'Fetching MapLibre GL and the elevation model.',
            failed: 'The 3D view could not start.',
            failedDetail: 'The 3D library could not be loaded. The 2D map keeps working.',
            retry: 'Try again',
            back: 'Back to 2D',
            noWebgl: 'This device cannot show the 3D map',
            noWebglDetail: 'Safari could not create a WebGL context — usually because the 2D map is already using the available graphics memory. Close other tabs or reload the page and try again.',
            contextLost: 'The 3D context was lost',
            contextLostDetail: 'The system released the graphics memory (the app went to the background, or memory ran low). Redrawing.',
            safeMode: 'safe mode (reduced quality)',
            pitch: 'Pitch',
            bearing: 'Bearing',
            exaggeration: 'Terrain exaggeration',
            reset: 'Reset',
            resetTitle: 'Return to the 2D camera',
            layers: 'Layers in 3D',
            statusIdle: 'Preparing the layers…',
            noLayers: 'No active layer. Switch layers on in the map panel.',
            viaProxy: 'via proxy',
            direct: 'direct',
            perTile: 'per tile (bbox)',
            unsupported: 'no 3D equivalent',
            terrainOff: 'The elevation model could not be loaded',
            mirrored: 'mirrored from the 2D map',
            base: 'base map',
            attribution: 'Sources',
            globe: 'Globe',
            globeTitle: 'Switch between the globe and a flat map',
            animation: 'Animation',
            animationCollapse: 'Collapse window',
            animationExpand: 'Expand window',
            lidar: 'LiDAR',
            lidarTitle: 'LiDAR hillshade opacity (above the basemap)',
            baseOpacity: 'Basemap',
            baseOpacityTitle: 'Basemap opacity (0 % = white)',
            lidarFailed: 'The LiDAR archive could not be read',
            lidarCredits: 'LiDAR elevation — {n} datasets (full list: info button)',
            dismiss: 'Dismiss'
        }
    };
    function t(key) { var l = lang(); return (COPY[l] && COPY[l][key]) || COPY.en[key] || key; }

    /* ═══════════════════════════════════════════════════════════════════════
     *  MAPLIBRE GL — lazy load (nothing is downloaded until 3D is opened)
     * ═══════════════════════════════════════════════════════════════════════ */
    function loadMapLibre() {
        if (MAPLIBRE) return Promise.resolve(MAPLIBRE);
        if (sdkPromise) return sdkPromise;
        var cfg = REGISTRY.config().maplibre || {};
        /* 1 MB of JS on a phone over cellular: the desktop timeout is far too
         * tight there, and a timeout is indistinguishable from a crash. */
        var timeoutMs = isMobile() ? (cfg.timeoutMsMobile || cfg.timeoutMs || 15000)
            : (cfg.timeoutMs || 15000);
        /* Keep one shared download, including its bounded retry. Failed script
         * nodes must not survive to execute alongside the next attempt. */
        function attempt(number) {
            return new Promise(function (resolve, reject) {
                var script = null;
                var settled = false;
                var timer = root.setTimeout(function () {
                    finish(new Error('Timed out loading MapLibre GL after ' + timeoutMs + 'ms'));
                }, timeoutMs);
                function finish(error) {
                    if (settled) return;
                    settled = true;
                    root.clearTimeout(timer);
                    if (script) {
                        script.onload = script.onerror = null;
                        if (script.parentNode) script.parentNode.removeChild(script);
                    }
                    var ns = root[cfg.namespace || 'maplibregl'];
                    if (ns && typeof ns.Map === 'function') {
                        MAPLIBRE = ns;
                        /* MapLibre fetches every tile — DEM, base map, and each
                         * derived tile — through one FIFO queue that allows 16
                         * requests at a time (8 while the camera moves). A
                         * derived tile is slow (it is drawn, not downloaded), so
                         * the DEM tiles the relief needs queue up behind it and
                         * the zoom shows holes until they arrive. Iconem's
                         * terrain-viewer raises the cap for exactly that reason
                         * (TerrainViewer.tsx: maplibregl.config
                         * .MAX_PARALLEL_IMAGE_REQUESTS = 48); phones get half. */
                        try {
                            if (ns.config) ns.config.MAX_PARALLEL_IMAGE_REQUESTS = isMobile() ? 24 : 48;
                        } catch (e) { /* an SDK without the knob keeps its default */ }
                        resolve(ns);
                    } else {
                        reject(error || new Error('MapLibre GL did not expose maplibregl.Map'));
                    }
                }
                if (root[cfg.namespace || 'maplibregl'] && typeof root[cfg.namespace || 'maplibregl'].Map === 'function') {
                    finish();
                    return;
                }
                if (cfg.css && !document.getElementById('map3d-sdk-css')) {
                    var link = document.createElement('link');
                    link.id = 'map3d-sdk-css';
                    link.rel = 'stylesheet';
                    link.href = cfg.css;
                    (document.head || document.documentElement).appendChild(link);
                }
                script = document.createElement('script');
                script.src = cfg.js;
                script.async = true;
                script.onload = function () { finish(); };
                script.onerror = function () {
                    finish(new Error('MapLibre GL could not be loaded from ' + cfg.js));
                };
                (document.head || document.documentElement).appendChild(script);
            }).catch(function (error) {
                if (number >= 2) throw error;
                return new Promise(function (resolve) { root.setTimeout(resolve, 500); })
                    .then(function () { return attempt(number + 1); });
            });
        }
        sdkPromise = attempt(1).catch(function (error) {
            sdkPromise = null;
            throw error;
        });
        return sdkPromise;
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  TILE TRANSPORT — direct, or through the same-origin proxy
     * -----------------------------------------------------------------------
     *  dl2d://<key>/{z}/{x}/{y}  — a layer the mirror found on the 2D map.
     *                              The tile URL is built by the Leaflet layer
     *                              itself (WMS bbox, ArcGIS exportImage, WMTS
     *                              KVP, canvas-recolouring subclass, …), so the
     *                              3D view never re-implements a provider.
     *  dl3d://<layer id>/{z}/{x}/{y}
     *                            — the registry fallback: a per-tile builder
     *                              the mirror could not translate.
     * ═══════════════════════════════════════════════════════════════════════ */
    function hostOfUrl(url) {
        var m = String(url || '').match(/^https?:\/\/([^/?#]+)/i);
        return m ? m[1].toLowerCase() : '';
    }

    function proxyBase() {
        var cfg = REGISTRY.config();
        return (cfg.proxy && cfg.proxy.enabled !== false && cfg.proxy.base) || '';
    }

    /** The registry's verdict for a host (falls back to “unknown”). */
    function registryHostPolicy(host) {
        if (state.supported[host] !== undefined) return state.supported[host];
        var policy = 'unknown';
        try {
            if (REGISTRY.hostPolicy) {
                var all = REGISTRY.hostPolicy();
                if (all[host]) policy = all[host];
            }
        } catch (e) { policy = 'unknown'; }
        state.supported[host] = policy;
        return policy;
    }

    function shouldProxy(host) {
        if (!proxyBase()) return false;
        /* A host the registry documents as CORS-serving (“never” through the
         * proxy — the ArcGIS tile hosts above all, tiles.arcgis.com serving
         * the Romanian 1 m / 2–5 m LiDAR pyramids) is never rerouted, whatever
         * a runtime verdict says. One misread failure used to send those
         * pyramids through the proxy for the rest of the session, where a
         * cold function answers blank tiles and the prepared disc “loads” as
         * nothing but the base map. The declaration wins. */
        if (registryHostPolicy(host) === 'never') return false;
        if (state.proxyHosts[host]) return true;
        if (state.directHosts[host]) return false;
        /* A verdict from this session (set when a host healed, or by an earlier
         * layer on the same host) beats the declaration. */
        if (readHostCache(host)) return state.proxyHosts[host] === true;
        return registryHostPolicy(host) === 'always';
    }

    /**
     * A host that answers no CORS headers fails silently in WebGL: every tile
     * is dropped, so the layer looks “not working”. Move it to the proxy and
     * make the sources that use it load again — MapLibre re-resolves every tile
     * through the protocol handlers, which now take the proxy route.
     */
    function healHost(host, layerId) {
        if (!host || state.proxyHosts[host]) return;
        /* Declared CORS hosts are never healed onto the proxy (shouldProxy
         * would ignore the verdict anyway — keep both honest). */
        if (registryHostPolicy(host) === 'never') return;
        state.proxyHosts[host] = true;
        writeHostCache(host, false);
        var retried = 0;
        Object.keys(state.rendered).forEach(function (id) {
            var entry = state.rendered[id];
            if (!entry || !entry.sourceIds) return;
            entry.sourceIds.forEach(function (sourceId) {
                var source = map && map.getSource(sourceId);
                if (!source || !source.tiles || !source.tiles.length) return;
                if (hostOfUrl(source.tiles[0]) !== host) return;
                if (setSourceTiles(sourceId, source.tiles.slice(), true)) retried += 1;
            });
        });
        pushError('host ' + host + ' has no CORS — retrying it through ' + proxyBase() +
            (layerId ? ' (' + layerId + ')' : '') + (retried ? ' — ' + retried + ' source(s) reloaded' : ''));
        /* A source MapLibre has not created yet (raster templates resolve per
         * tile, so the host is only known then) still benefits: the next sync
         * creates it with the healed policy. */
        scheduleSync();
    }

    function readHostCache(host) {
        try {
            var value = root.sessionStorage && root.sessionStorage.getItem('dl3d.cors.' + host);
            if (value === '1') { state.directHosts[host] = true; return true; }
            if (value === '0') { state.proxyHosts[host] = true; return true; }
        } catch (e) { /* storage can be blocked */ }
        return false;
    }

    function writeHostCache(host, direct) {
        try {
            if (root.sessionStorage) root.sessionStorage.setItem('dl3d.cors.' + host, direct ? '1' : '0');
        } catch (e) { /* ignore */ }
    }

    /** Did the service answer with an HTTP status (rather than fail the fetch)? */
    function answeredWithStatus(error) {
        return !!(error && /^\d{3}\s+for\s/.test(String(error.message || '')));
    }

    /** A request the caller cancelled — never a verdict about the host.
     * MapLibre aborts tile loads whenever the camera moves or a source
     * reloads, and the prefetch aborts its own tiles at its 45 s deadline;
     * both arrive here as an AbortError, indistinguishable from a genuine
     * network failure unless the name is checked. */
    function isAbortError(error) {
        return !!(error && (error.name === 'AbortError' || error.code === 20));
    }

    /** Fetch one tile, healing a host that turns out to have no CORS. */
    /* ═══════════════════════════════════════════════════════════════════════
     *  PREFETCHED TILES — the LiDAR focus disc
     * -----------------------------------------------------------------------
     *  A LiDAR hillshade is heavy (a 1 m ArcGIS tile is tens of kilobytes, and
     *  the same tiles are what MapLibre decodes into a texture), so opening 3D
     *  over one used to show a half-drawn sheet while a pyramid of tiles the
     *  user may never look at was being fetched. js/lidar-3d-focus.js therefore
     *  asks for a point, downloads exactly the tiles of that disc (one fixed
     *  1 km radius — see MAP_3D_TERRAIN.md §6.4 for why the distance choice
     *  went away), and only then lets 3D open.
     *
     *  What is downloaded is kept HERE, in memory, keyed by upstream URL:
     *    state.primed[url]     – what the service sent (never re-downloaded)
     *    state.primedOut[url]  – { sig, data } after the CSS-blend repaint and
     *                            the disc clip, i.e. the exact bytes MapLibre
     *                            is handed (never re-encoded either)
     *  The cache is byte-budgeted and FIFO-evicted, lives across 3D sessions
     *  (closing 3D and opening it again on the same disc is instant) and is
     *  dropped tile by tile when the focus moves or closes.
     * ═══════════════════════════════════════════════════════════════════════ */
    var PRIME_DESKTOP = { entries: 2400, bytes: 96 * 1024 * 1024 };
    /* A 1 km disc prepared to a z18 native maximum is ~480 tiles, and every
     * one is held twice (the bytes the service sent + the clipped/repainted
     * copy the deck is handed). 900/28 MB could not hold that: the oldest
     * entries were evicted while the prefetch was still running, and a zoom
     * back out or in re-requested them. 1400/48 MB holds the deepest disc a
     * phone is likely to meet without approaching desktop's 96 MB. */
    var PRIME_MOBILE = { entries: 1400, bytes: 48 * 1024 * 1024 };

    function primeBudget() { return isMobile() ? PRIME_MOBILE : PRIME_DESKTOP; }

    function primeBytesOf(data) {
        if (!data) return 0;
        if (typeof data.byteLength === 'number') return data.byteLength;
        /* An ImageBitmap: what it holds, not what it is worth. */
        if (typeof data.width === 'number' && typeof data.height === 'number') return data.width * data.height * 4;
        return 0;
    }

    /** The bytes the service sent for this tile, or null. */
    function primedRaw(url) {
        var hit = url ? state.primed[url] : null;
        if (!hit) return null;
        state.primedHits += 1;
        return hit;
    }

    /**
     * The finished bytes (blend repainted, disc clipped) for this tile, or null.
     * `sig` is the pipeline signature: a tile of a layer whose blend/clip
     * changed is recomputed from the raw bytes instead of being reused.
     */
    function primedOutput(url, sig) {
        var hit = url ? state.primedOut[url] : null;
        if (!hit || hit.sig !== (sig || '')) return null;
        state.primedHits += 1;
        return hit.data;
    }

    function primedPut(url, data, output, sig) {
        if (!url || !data) return;
        var store = output ? state.primedOut : state.primed;
        var entry = output ? { sig: sig || '', data: data } : data;
        var previous = store[url];
        if (previous) {
            state.primedBytes -= primeBytesOf(previous.data || previous);
        } else if (!state.primed[url] && !state.primedOut[url]) {
            /* One FIFO slot per tile, not per store. A tile whose bytes were
             * repainted for the relief is the same tile: counting it twice made
             * the bar's “N tiles ready” and status().lidar.primed.entries say
             * double, and cost the cache half its budget before it evicted. */
            state.primedOrder.push(url);
        }
        store[url] = entry;
        state.primedBytes += primeBytesOf(data);
        var budget = primeBudget();
        while (state.primedOrder.length > budget.entries || state.primedBytes > budget.bytes) {
            var oldest = state.primedOrder.shift();
            if (oldest === undefined) break;
            var raw = state.primed[oldest];
            var out = state.primedOut[oldest];
            if (raw) { state.primedBytes -= primeBytesOf(raw); delete state.primed[oldest]; }
            if (out) { state.primedBytes -= primeBytesOf(out.data); delete state.primedOut[oldest]; }
        }
    }

    /** Forget prefetched tiles (no filter = all of them). */
    function clearPrimed(filter) {
        state.primedOrder.slice().forEach(function (url) {
            if (filter && !filter(url)) return;
            var raw = state.primed[url];
            var out = state.primedOut[url];
            if (raw) state.primedBytes -= primeBytesOf(raw);
            if (out) state.primedBytes -= primeBytesOf(out.data);
            delete state.primed[url];
            delete state.primedOut[url];
            var at = state.primedOrder.indexOf(url);
            if (at !== -1) state.primedOrder.splice(at, 1);
        });
        if (state.primedBytes < 0) state.primedBytes = 0;
        return true;
    }

    function fetchTile(url, abortController, options) {
        options = options || {};
        /* Already downloaded for this very tile? Then there is no request to
         * make — this is what makes the prefetched disc appear instantly. */
        if (!options.force) {
            var primed = primedRaw(url);
            if (primed) return Promise.resolve({ data: primed });
        }
        var signal = abortController && abortController.signal;
        var host = hostOfUrl(url);
        var useProxy = shouldProxy(host);
        /* Two ways through the proxy: a registry layer is rebuilt server-side
         * from its definition (`?layer=…`, the normal path), a mirrored 2D
         * layer is relayed as the exact URL its own Leaflet layer produced
         * (`?u=…`, host allow-listed). */
        function proxiedUrl() {
            return options.proxyUrl || (proxyBase() + '?u=' + encodeURIComponent(url));
        }
        /* Mirrored WMS layers: 2D Leaflet loads them as plain <img> (no CORS
         * needed), so most WMS hosts have never had to send CORS headers.
         * Trying direct first cost every tile of the first wave a failed
         * fetch + retry through the proxy — the "WMS crawls in 3D" report.
         * The dl2d handler flags those (preferProxy): one proxied request
         * per tile from the start, direct kept as fallback if the proxy
         * refuses the host (403 = not on its allow-list). */
        if (options.preferProxy && proxyBase()) useProxy = true;
        var target = useProxy ? proxiedUrl() : url;
        /* A “blank” from the proxy is an upstream failure wearing a 200 (a
         * 1×1 transparent PNG + X-Map3D-Tile: blank): fine to hand MapLibre
         * for one frame, but the caller must know — cached as if it were the
         * tile, it turns into a permanently invisible piece of the disc, and
         * counted by the prefetch it is a “prepared” tile that does not
         * exist. fetchTile flags it; the caches stay out of it (below). */
        var blankTile = false;
        function noteBlank(response) {
            if (response && response.headers && response.headers.get('X-Map3D-Tile') === 'blank') {
                blankTile = true;
                if (!state.blankWarned[target]) {
                    state.blankWarned[target] = true;
                    pushError('proxy returned a blank tile (' + (response.headers.get('X-Map3D-Upstream') || '?') +
                        ') for ' + url.slice(0, 120));
                }
            }
        }
        return root.fetch(target, { mode: 'cors', credentials: 'omit', signal: signal })
            .then(function (response) {
                if (response && response.ok) {
                    noteBlank(response);
                    return response;
                }
                if (useProxy && response && response.status === 403) {
                    return response.json().then(function (body) {
                        throw new Error('proxy refused ' + host + ': ' + ((body && body.error) || 'not allowed'));
                    }, function () {
                        throw new Error('proxy refused ' + host);
                    });
                }
                throw new Error(((response && response.status) || 0) + ' for ' + target);
            })
            .catch(function (error) {
                /* A cancelled request is not a CORS verdict either: MapLibre
                 * aborts tile loads on every camera move and source reload,
                 * and the prefetch aborts its own tiles at its deadline.
                 * Reading an abort as “no CORS” moved tiles.arcgis.com onto
                 * the proxy for the whole browser session (sessionStorage
                 * included) and then retried with the same dead signal, so
                 * the tile failed anyway and every later tile of the
                 * Romanian LiDAR pyramids paid the proxy hop — where a cold
                 * function answers blanks and the layer “never loads” (the
                 * “Romania 1m/pixel agregare appears for a moment, then only
                 * the base map is visible” report). Nobody is waiting for
                 * this tile any more: let the abort be an abort. */
                if (isAbortError(error)) throw error;
                /* The service ANSWERED (a 404 for a tile beyond its coverage, a
                 * 500, …): that is not a CORS verdict. Treating every HTTP
                 * error as “no CORS” moved whole hosts onto the proxy for the
                 * rest of the session, and a tile the service simply does not
                 * have then cost an extra hop — or, where the proxy refuses the
                 * host, turned into a hole in the terrain. */
                if (answeredWithStatus(error)) throw error;
                if (useProxy && !options.proxyUrl) {
                    /* Proxy refused/unreachable: a CORS-enabled upstream can
                     * still serve the tile directly — better than a hole. */
                    return root.fetch(url, { mode: 'cors', credentials: 'omit', signal: signal });
                }
                if (!useProxy && proxyBase() && host && registryHostPolicy(host) !== 'never') {
                    /* A CORS-less host fails exactly like this: remember the
                     * verdict for the session and retry through the proxy. */
                    state.proxyHosts[host] = true;
                    writeHostCache(host, false);
                    pushError('host ' + host + ' has no CORS — serving its tiles through ' + proxyBase());
                    return root.fetch(proxiedUrl(), { mode: 'cors', credentials: 'omit', signal: signal });
                }
                throw error;
            })
            .then(function (response) {
                if (!response || !response.ok) throw new Error(((response && response.status) || 0) + ' for ' + url);
                /* The fallback fetches in the catch above never passed the
                 * first .then, so the blank check runs here too. */
                noteBlank(response);
                return response.arrayBuffer();
            })
            .then(function (data) { return { data: data, blank: blankTile }; });
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  CSS BLEND MODES THE MIRROR CANNOT CARRY
     * -----------------------------------------------------------------------
     *  The 2D map paints the Romanian 1 m / 2 m LiDAR hillshades with
     *  `filter: invert(1); mix-blend-mode: screen` (css/styles.css). MapLibre
     *  has no blend modes, so a mirrored tile arrived as the service sent it —
     *  an opaque white sheet over the terrain, which is exactly the “these
     *  LiDAR layers never load in 3D” report. The mirror repaints every such
     *  tile (white, alpha = 1 − luminance) in js/map3d-mirror.js before it is
     *  handed to MapLibre; this is where the fetch and that repaint meet.
     *
     *  The repainted bytes are kept: MapLibre evicts decoded tiles, and
     *  re-downloading *and* re-encoding a 1 m hillshade tile every time the user
     *  pans back over it is what made these layers feel like they never load.
     * ═══════════════════════════════════════════════════════════════════════ */
    var BLEND_CACHE_MAX = 160;
    /* A repainted tile is kept as an ImageBitmap when the browser can make one
     * (0.1 ms against a median 99 ms for the PNG round trip — see
     * js/map3d-mirror.js tileBitmap), so the cache is budgeted in bytes: 256 px
     * tiles are 262 KB each, 512 px ones a megabyte. */
    var BLEND_CACHE_BYTES = { desktop: 32 * 1024 * 1024, mobile: 12 * 1024 * 1024 };

    /** An ImageBitmap (the browser closes it for us only when we say so). */
    function isBitmapData(data) {
        return !!(data && typeof data.width === 'number' && typeof data.close === 'function');
    }

    /** What a finished tile holds in memory. */
    function tileDataBytes(data) {
        if (!data) return 0;
        if (typeof data.byteLength === 'number') return data.byteLength;
        if (typeof data.width === 'number' && typeof data.height === 'number') return data.width * data.height * 4;
        return 0;
    }

    /**
     * An independent copy of a finished tile, or null when there can be none.
     *
     * MapLibre takes a tile over: it uploads a bitmap, and older versions
     * transferred a protocol response's ArrayBuffer to their worker (detached).
     * So a cache keeps a copy of its own and hands out another one on every
     * hit: whatever the map does with a tile never reaches the cache.
     */
    function cloneTileData(data) {
        if (isBitmapData(data)) {
            if (typeof root.createImageBitmap !== 'function') return Promise.resolve(null);
            try { return Promise.resolve(root.createImageBitmap(data)).catch(function () { return null; }); }
            catch (e) { return Promise.resolve(null); }
        }
        if (data && typeof data.slice === 'function') return Promise.resolve(data.slice(0));
        return Promise.resolve(null);
    }

    function releaseTileData(data) {
        if (!isBitmapData(data)) return;
        try { data.close(); } catch (e) { /* already closed */ }
    }

    /** Keep the newest repainted tiles up to the budget. */
    function blendCachePut(url, data) {
        /* Two requests for one tile can finish in any order: the one that
         * arrives second replaces the first, which is released here. */
        if (state.blendCache[url]) releaseTileData(state.blendCache[url]);
        var keys = Object.keys(state.blendCache);
        if (keys.length >= BLEND_CACHE_MAX) {
            releaseTileData(state.blendCache[keys[0]]);
            delete state.blendCache[keys[0]];
        }
        state.blendCache[url] = data;
        var budget = isMobile() ? BLEND_CACHE_BYTES.mobile : BLEND_CACHE_BYTES.desktop;
        keys = Object.keys(state.blendCache);
        var total = 0;
        for (var i = 0; i < keys.length; i += 1) total += tileDataBytes(state.blendCache[keys[i]]);
        /* The newest entry (the last key) always stays. */
        for (var k = 0; total > budget && k < keys.length - 1; k += 1) {
            total -= tileDataBytes(state.blendCache[keys[k]]);
            releaseTileData(state.blendCache[keys[k]]);
            delete state.blendCache[keys[k]];
        }
    }

    function blendedTile(layer, url, payload) {
        var blend = typeof MIRROR.blendOf === 'function' ? MIRROR.blendOf(layer) : null;
        if (!blend) return Promise.resolve(payload);
        var size = 256;
        try { if (layer && layer.getTileSize) size = layer.getTileSize().x || 256; } catch (e) { size = 256; }
        if (typeof MIRROR.retintTile !== 'function') return Promise.resolve(payload);
        /* A prefetched tile is already repainted — the disc the user prepared
         * must be served from memory, not recomputed on the first pan. */
        var prefetched = prefetchedForLayer(url, layer, blend);
        if (prefetched) return Promise.resolve(prefetched);
        function repaint() {
            return MIRROR.retintTile(payload, size, blend).then(function (data) {
                state.retintedTiles += 1;
                return cloneTileData(data).then(function (kept) {
                    if (kept) blendCachePut(url, kept);
                    return data;
                });
            }, function (error) {
                /* An un-repainted tile is wrong but visible, and it beats a hole in
                 * the terrain: keep it, and say so once. */
                if (!state.blendWarned) {
                    state.blendWarned = true;
                    pushError('could not repaint the blended tiles of ' + url.slice(0, 120) + ': ' +
                        ((error && error.message) || error));
                }
                return payload;
            });
        }
        var hit = state.blendCache[url];
        if (!hit) return repaint();
        /* Never the cached tile itself (see cloneTileData). */
        return cloneTileData(hit).then(function (copy) {
            if (copy) return copy;
            /* No copy, no share: MapLibre takes a tile over, so the kept one
             * is dropped and this tile repainted. */
            if (state.blendCache[url] === hit) delete state.blendCache[url];
            releaseTileData(hit);
            return repaint();
        });
    }

    /* ── finished tiles of the layers that draw themselves ─────────────────
     * (Iconem's terrain-viewer: lib/tile-result-cache.ts, withTileResultCache)
     *
     * MapLibre drops a source's tiles when its layer is hidden, when the
     * source is reloaded and when its own cache makes room — then asks for
     * them again. A tile of a canvas layer costs a DEM fetch and a worker
     * render every time, so zooming back out, or switching a mode off and on,
     * used to redraw the whole view. The dl2d:// URL already carries
     * the layer (its Leaflet stamp), the tile and the revision of its pixels
     * (?r=…), so what came out of it can be kept under it: a rebuilt layer or
     * a turned light is a different key, never a stale tile. */
    var RENDER_CACHE_BYTES = { desktop: 48 * 1024 * 1024, mobile: 16 * 1024 * 1024 };

    /** Forget one kept tile (the oldest by age when no URL is given). */
    function renderCacheDrop(cache, url) {
        var key = url === undefined ? cache.entries.keys().next().value : url;
        if (key === undefined || !cache.entries.has(key)) return;
        var entry = cache.entries.get(key);
        cache.entries.delete(key);
        cache.bytes -= tileDataBytes(entry);
        releaseTileData(entry);
    }

    /** Draw one tile through its layer and keep a copy of what came out. */
    function drawRenderedTile(layer, templateUrl, z, x, y, abortController, budget) {
        var cache = state.renderCache;
        var signal = abortController && abortController.signal;
        return MIRROR.renderTile(layer, z, x, y, 15000, signal).then(function (data) {
            state.renderedTiles += 1;
            var bytes = tileDataBytes(data);
            /* Nothing to keep for a tile nobody will see, and nothing worth a
             * quarter of the budget. */
            if (!bytes || bytes > budget / 4 || (signal && signal.aborted)) return data;
            return cloneTileData(data).then(function (kept) {
                if (!kept) return data;
                /* Another request for this tile may have finished first. */
                renderCacheDrop(cache, templateUrl);
                cache.entries.set(templateUrl, kept);
                cache.bytes += bytes;
                while (cache.bytes > budget && cache.entries.size > 1) renderCacheDrop(cache);
                return data;
            });
        });
    }

    function renderedTile(layer, templateUrl, z, x, y, abortController) {
        var cache = state.renderCache;
        var budget = isMobile() ? RENDER_CACHE_BYTES.mobile : RENDER_CACHE_BYTES.desktop;
        var hit = cache.entries.get(templateUrl);
        if (!hit) {
            cache.misses += 1;
            return drawRenderedTile(layer, templateUrl, z, x, y, abortController, budget);
        }
        cache.hits += 1;
        cache.entries.delete(templateUrl);                  /* refresh its age */
        cache.entries.set(templateUrl, hit);
        /* Never the kept tile itself (see cloneTileData). */
        return cloneTileData(hit).then(function (copy) {
            if (copy) return copy;
            /* No copy, no share: MapLibre takes a tile over (it may close a
             * bitmap), so the kept one is dropped and the tile drawn again. */
            renderCacheDrop(cache, templateUrl);
            return drawRenderedTile(layer, templateUrl, z, x, y, abortController, budget);
        });
    }

    function clearRenderCache() {
        var cache = state.renderCache;
        cache.entries.forEach(function (entry) { releaseTileData(entry); });
        cache.entries = new Map();
        cache.bytes = 0;
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  THE LIDAR FOCUS — the chosen layers, whole or over one prepared disc
     * -----------------------------------------------------------------------
     *  js/lidar-3d-focus.js decides WHICH LiDAR layers may be draped, and
     *  whether they are drawn entirely (scope 'full') or over one prepared
     *  disc (scope 'disc'); everything else here is the enforcement:
     *
     *    • plan()        drops every other LiDAR layer, so 3D can never try to
     *                    drape two national pyramids at once (the report that
     *                    starts this work: “Romania 1m/pixel agregare / AB …
     *                    slow, broken, or simply never there”).
     *    • renderRaster() gives the focused source the disc's bounds, so
     *                    MapLibre never asks for a tile outside the prepared
     *                    area — the difference between a few hundred tiles and
     *                    a country.
     *    • the protocols below clip every tile of that layer to the disc, so
     *                    what the user prepared is exactly what is drawn.
     *    • prefetchTiles() does the preparing: the same fetchTile/blend/clip
     *                    path the 3D view uses, stored in state.primed.
     * ═══════════════════════════════════════════════════════════════════════ */

    /* ── one decision, two scopes, one or more layers ─────────────────────
     * A focus is
     *
     *   { scope: 'disc' | 'full',
     *     layers: [ { key, lidarKey, defId, label, plan? } ],
     *     mask?, bounds?, plan? }
     *
     * `disc` prepares (and clips to) the 1 km circle the user picked; `full`
     * drapes the chosen layers entirely, with no prepared area and no clip.
     * A single-layer focus written the old way ({ key, lidarKey, defId, lat,
     * lng, radiusKm, plan }) is normalised into the same shape on the way in
     * (setLidarFocus below), so every reader here has one form to deal with. */
    function focusLayers(focus) {
        var f = focus || state.focus;
        if (!f) return [];
        if (Array.isArray(f.layers) && f.layers.length) return f.layers;
        if (f.key || f.lidarKey || f.defId) {
            return [{
                key: f.key || null,
                lidarKey: f.lidarKey || null,
                defId: f.defId || null,
                label: f.label || '',
                plan: f.plan || null
            }];
        }
        return [];
    }

    /** 'disc', 'full', or null when there is no focus at all. */
    function focusScope(focus) {
        var f = focus || state.focus;
        if (!f) return null;
        if (f.scope === 'disc' || f.scope === 'full') return f.scope;
        /* Written before scopes existed: a focus that carries a disc is a disc. */
        return (f.mask && Number(f.mask.radiusKm) > 0) || Number(f.radiusKm) > 0 ? 'disc' : 'full';
    }

    /**
     * Does this key (deck key, family key, registry id or `def:` id) name one
     * of the focused layers?
     *
     * Four spellings of the same layer meet here: the deck key of the live 2D
     * layer (`2d.<stamp>`), the family key (`lidar.ro1m`), the registry id as
     * a focus stores it (`lidar.fr-mnh`) and the registry id as the deck
     * addresses it (`def:lidar.fr-mnh`). A disc belongs to the layer,
     * whichever of them names it — the def: form used to fall through, so a
     * registry-drawn LiDAR layer was bounded to the disc but never clipped to
     * it.
     */
    function keyNamesFocusLayer(key, layer) {
        if (!key || !layer) return false;
        if (key === layer.key || key === layer.lidarKey) return true;
        if (layer.defId && (key === layer.defId || key === 'def:' + layer.defId)) return true;
        return false;
    }

    /** Does this deck item / registry definition belong to a focused LiDAR layer? */
    function focusMatches(item) {
        if (!state.focus || !item) return false;
        var layers = focusLayers();
        for (var i = 0; i < layers.length; i += 1) {
            /* Two key spaces meet here. The deck key of a mirrored layer
             * (`2d.<stamp>`) is what dl2d:// and the disc clip are addressed by;
             * the LiDAR family key the tag carries (`lidar.ro1m`,
             * `def:lidar.fr-mnh`) is what the dialog, the mirror item and the
             * registry agree on. A focus carries both, and either may be the
             * one that names this item. */
            if (keyNamesFocusLayer(item.lidarKey, layers[i])) return true;
            /* The deck key itself: a focus is built FROM the live layer of that
             * key (js/lidar-3d-focus.js → activeLayers()), so a layer that lost
             * its family tag — a `window._lidarGroup` member rebuilt by a
             * country module, a layer added after the dialog was opened — still
             * matches the decision the user made instead of being dropped as
             * "missing". */
            if (item.key && layers[i].key && item.key === layers[i].key) return true;
            if (item.defId && layers[i].defId && item.defId === layers[i].defId) return true;
        }
        return false;
    }

    function focusKeyOf(item) {
        if (!item) return null;
        return item.lidarKey || item.defId || null;
    }

    /** The disc a mirrored layer / registry definition is drawn inside. */
    function maskOf(key) {
        var f = state.focus;
        if (!f || !key) return null;
        /* A whole-layer focus has no disc: nothing is bounded, nothing clipped. */
        if (focusScope(f) === 'full') return null;
        var layers = focusLayers(f);
        for (var i = 0; i < layers.length; i += 1) {
            if (keyNamesFocusLayer(key, layers[i])) return f.mask || f;
        }
        return null;
    }
    function focusMaskFor(key) { return maskOf(key); }

    /** The prepared plan of one focused layer (its zoom ceiling), or null. */
    function planForLayer(key) {
        var f = state.focus;
        if (!f || !key) return null;
        var layers = focusLayers(f);
        for (var i = 0; i < layers.length; i += 1) {
            if (keyNamesFocusLayer(key, layers[i])) return layers[i].plan || f.plan || null;
        }
        return f.plan || null;
    }

    /** The disc's identity, for a given layer ('' when that layer has no disc). */
    function focusSigFor(key) {
        var mask = maskOf(key);
        if (!mask) return focusScope() === 'full' ? 'full' : '';
        return 'disc@' + mask.lat + ',' + mask.lng + ',' + mask.radiusKm;
    }

    /**
     * The identity of the finishing pipeline a tile goes through. Prepared bytes
     * may only be reused while this is unchanged (same blend, same disc); a
     * focus that moved, or a layer that switched product, recomputes.
     */
    function pipelineSigFor(key, url) {
        var layer = key && MIRROR.layerByKey ? MIRROR.layerByKey(key) : null;
        var blend = layer && typeof MIRROR.blendOf === 'function' ? (MIRROR.blendOf(layer) || '') : '';
        return blend + '|' + focusSigFor(key);
    }

    /** True when the focus disc excludes this tile of the focused layer on purpose. */
    function focusExcludesTile(key, z, x, y) {
        var mask = focusMaskFor(key);
        if (!mask || !MIRROR.disc || typeof MIRROR.disc.touchesTile !== 'function') return false;
        return !MIRROR.disc.touchesTile(mask, z, x, y);
    }

    /** The prepared bytes of this tile, when it belongs to the focused layer. */
    function prefetchedForLayer(url, layer, blend) {
        var key = layer ? MIRROR.keyFor(layer) : null;
        if (!key || state.primedLayer[url] !== key) return null;
        return primedOutput(url, (blend || '') + '|' + focusSigFor(key));
    }

    /**
     * Clip a finished tile to the focused disc.
     *
     * Resolves with the bytes to hand MapLibre: the tile itself when it is
     * entirely inside the disc, a transparent 1×1 PNG when the disc excludes it
     * completely, and repainted PNG bytes for the tiles the rim crosses. Only
     * the focused layer is ever clipped, and only its own tiles are remembered.
     */
    function clipFocusedTile(key, url, payload, tile) {
        var mask = focusMaskFor(key);
        if (!mask || !payload || !MIRROR.disc || typeof MIRROR.disc.maskTile !== 'function') {
            return Promise.resolve(payload);
        }
        var sig = pipelineSigFor(key, url);
        var layer = MIRROR.layerByKey(key);
        var size = 256;
        try { if (layer && layer.getTileSize) size = layer.getTileSize().x || 256; } catch (e) { size = 256; }
        return MIRROR.disc.maskTile(payload, size, tile, mask).then(function (bytes) {
            var data = bytes || MIRROR.disc.blankTile();
            state.primedLayer[url] = key;
            primedPut(url, data, true, sig);
            return data;
        }, function (error) {
            /* The clip could not be computed (a browser with no canvas to
             * repaint in, a tile that would not decode). Keep the tile as it
             * is — a rim tile that runs a few pixels past the edge of the disc
             * beats a hole in the middle of it — and remember it as prepared
             * so the next frame does not pay for the same failure again. */
            if (!state.clipWarned) {
                state.clipWarned = true;
                pushError('could not clip a tile of ' + (key || '?') + ' to the LiDAR disc: ' +
                    ((error && error.message) || error));
            }
            state.primedLayer[url] = key;
            primedPut(url, payload, true, sig);
            return payload;
        });
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  PREFETCH — “mold the disc onto the relief before entering 3D”
     * -----------------------------------------------------------------------
     *  js/lidar-3d-focus.js plans the tiles (which zooms, which z/x/y, inside
     *  the 1 km entry disc) and hands the list over. Every tile goes through
     *  the SAME path the 3D view would use — fetchTile (proxy/CORS decisions
     *  included), the CSS-blend repaint, the disc clip — so nothing can be
     *  prepared one way and drawn another. What comes out is in memory
     *  (state.primed / state.primedOut) and 3D opens on a disc that is already
     *  there.
     *
     *  Concurrency is modest (6, 4 on phones) on purpose: the point of the
     *  exercise is a provider that stops answering when 200 tiles are asked for
     *  at once, and a progress bar that actually advances.
     * ═══════════════════════════════════════════════════════════════════════ */
    function prefetchConcurrency() { return isMobile() ? 4 : 6; }

    function prefetchTiles(list, options) {
        options = options || {};
        /* The canvas route resolves each tile's layer through the mirror's
         * key table (MIRROR.layerByKey), and the blend/clip signature is
         * computed from that same layer — but the table is only filled by
         * collect(), which the viewer otherwise runs once 3D is already
         * opening. On a first entry the prefetch therefore found no layer
         * behind any key: every canvas tile rejected (“the 2D layer did
         * not finish drawing”), blended tiles were stored under a
         * signature the serve path never asks for, and the dialog folded
         * into 3D with a disc that existed only on paper — the view then
         * depended on live per-tile requests, and sometimes showed the
         * base map alone. Collect first, exactly as the view will see it. */
        collectMirror();
        var entries = (list || []).slice();
        var entryIndex = 0;
        var requestedTotal = Number(options.total);
        var total = options.total != null && isFinite(requestedTotal)
            ? Math.max(0, Math.floor(requestedTotal)) : entries.length;
        var report = {
            total: total, done: 0, prepared: 0, failed: 0, stopped: false,
            bytes: 0, startedAt: Date.now(), finishedAt: 0, errors: []
        };
        if (!total) {
            report.finishedAt = Date.now();
            if (options.onProgress) { try { options.onProgress(report); } catch (e) { /* ignore */ } }
            return Promise.resolve(report);
        }
        state.prefetchCount = (state.prefetchCount || 0) + 1;
        state.prefetching = true;
        var concurrency = Math.max(1, Math.min(12, Number(options.concurrency) || prefetchConcurrency()));
        var cancelled = false;

        function takeEntry() {
            if (entryIndex < entries.length) return entries[entryIndex++];
            if (typeof options.nextEntry === 'function') {
                try { return options.nextEntry() || null; }
                catch (error) { return { error: String((error && error.message) || error) }; }
            }
            return null;
        }

        function stopped() {
            if (report.done >= total) return true;          /* nothing left to do */
            if (!options.shouldStop) return false;
            var yes = false;
            try { yes = !!options.shouldStop(report); } catch (e) { yes = false; }
            if (yes) cancelled = true;
            return yes;
        }

        function prepare(entry) {
            if (entry && entry.error) return Promise.reject(new Error(String(entry.error)));
            var defId = entry.defId || null;
            var key = entry.layerKey || (defId ? 'def:' + defId : null);
            /* The tile's identity. Named `tileId`, not `tile`: the fetch below
             * resolves with its own `tile` ({ data }), and a callback parameter
             * of the same name shadowed this object — so the disc clip was
             * handed { data } instead of { z, x, y }, read z/x/y as undefined,
             * classified every tile of the disc as "outside it" and stored the
             * transparent 1×1 PNG as the prepared bytes. The dialog reported
             * every tile as downloaded and draped, and 3D showed an empty disc:
             * "it says it is loading them and nothing appears". */
            var tileId = { z: entry.z, x: entry.x, y: entry.y };
            /* The deck key this tile is served under in 3D — the SAME
             * substituted URL the dl2d:// protocol handler asks for, so a
             * prepared tile is found again (a raw template with {z}/{x}/{y} in
             * it is one shared key for every tile of the layer). */
            var templateUrl = (entry.template && String(entry.template).indexOf('{') === -1)
                ? String(entry.template)
                : (key ? 'dl2d://' + key + '/' + entry.z + '/' + entry.x + '/' + entry.y : (entry.url || ''));

            /* A layer that draws its own tiles (a country module building a
             * WMS GetMap per tile) has no URL to fetch: it is rendered through
             * the live 2D layer, exactly as the dl2d:// protocol does it. */
            if (entry.route === 'canvas') {
                if (typeof MIRROR.renderTile !== 'function') return Promise.reject(new Error('no renderTile in the mirror'));
                if (focusExcludesTile(key, entry.z, entry.x, entry.y)) {
                    state.primedLayer[templateUrl] = key;
                    primedPut(templateUrl, MIRROR.disc.blankTile(), true, pipelineSigFor(key, templateUrl));
                    return Promise.resolve();
                }
                return MIRROR.renderTile(MIRROR.layerByKey(key), entry.z, entry.x, entry.y).then(function (bytes) {
                    /* renderTile repaints a CSS-blended layer itself. */
                    return clipFocusedTile(key, templateUrl, bytes, tileId).then(function (prepared) {
                        /* A normal (non-LiDAR) canvas tile has no fetch URL to
                         * warm in the browser cache. Keep the finished pixels
                         * under the dl2d:// address the map will request. */
                        if (!focusMaskFor(key) && prepared) {
                            state.primedLayer[templateUrl] = key;
                            primedPut(templateUrl, prepared, true, pipelineSigFor(key, templateUrl));
                        }
                    });
                });
            }

            var proxyUrl = null;
            var preferProxy = !!entry.preferProxy;
            if (defId) {
                var def = REGISTRY.get(defId);
                if (!def) return Promise.reject(new Error('unknown layer ' + defId));
                proxyUrl = REGISTRY.proxyTemplate(def, { time: REGISTRY.timeOf(def), mode: REGISTRY.modeOf(def, {}) });
            }
            /* One tile, one deadline. The prefetch used to fetch with no
             * timeout at all: a provider that accepts the connection and
             * then stalls (the classic throttled-ArcGIS behaviour under a
             * six-lane burst) parked a worker for good, the progress sat a
             * tile short of done, and the entry never handed over — the
             * fetch “finished” and nothing else happened. A timed-out tile
             * simply counts as failed; 3D opens without it and asks again
             * on demand. */
            var abort = null;
            var abortTimer = null;
            var timeoutMs = options.tileTimeoutMs == null ? 45000 : Number(options.tileTimeoutMs);
            if (timeoutMs > 0 && typeof root.AbortController === 'function') {
                try {
                    abort = new root.AbortController();
                    abortTimer = root.setTimeout(function () {
                        try { abort.abort(); } catch (e) { /* ignore */ }
                    }, timeoutMs);
                } catch (e) { abort = null; abortTimer = null; }
            }
            var request = fetchTile(entry.url, abort, { proxyUrl: proxyUrl, preferProxy: preferProxy });
            if (abortTimer) {
                request = request.then(function (value) {
                    root.clearTimeout(abortTimer);
                    return value;
                }, function (error) {
                    root.clearTimeout(abortTimer);
                    throw error;
                });
            }
            return request
                .then(function (fetched) {
                    /* A proxy blank must never pose as a prepared tile: it
                     * would be prime-cached, counted as downloaded by the
                     * dialog and then draped as a transparent nothing — the
                     * fetches “finish”, 3D opens, and only the base map
                     * shows. Counting it failed is honest: the dialog says
                     * so and the live view asks the service again. */
                    if (fetched.blank) throw new Error('the tile proxy answered a blank tile for ' + entry.url);
                    primedPut(entry.url, fetched.data, false);
                    report.bytes += primeBytesOf(fetched.data);
                    var layer = key && MIRROR.layerByKey ? MIRROR.layerByKey(key) : null;
                    return blendedTile(layer, entry.url, fetched.data).then(function (bytes) {
                        return clipFocusedTile(key, entry.url, bytes, tileId).then(function () {});
                    });
                });
        }

        function worker() {
            if (stopped()) return Promise.resolve();
            var entry = takeEntry();
            if (!entry) return Promise.resolve();
            var prepared;
            try { prepared = prepare(entry); }
            catch (error) { prepared = Promise.reject(error); }
            return Promise.resolve(prepared).then(function () {
                report.done += 1;
                report.prepared += 1;
            }, function (error) {
                report.done += 1;
                report.failed += 1;
                if (report.errors.length < 5) {
                    report.errors.push(String((error && error.message) || error) + ' — ' +
                        (entry.url || entry.template || entry.layerKey || 'tile'));
                }
            }).then(function () {
                if (options.onProgress) { try { options.onProgress(report); } catch (e) { /* ignore */ } }
                return worker();
            });
        }

        var lanes = [];
        for (var i = 0; i < concurrency; i += 1) lanes.push(worker());
        return Promise.all(lanes).then(function () {
            report.stopped = cancelled;
            report.finishedAt = Date.now();
            state.prefetchCount = Math.max(0, (state.prefetchCount || 1) - 1);
            state.prefetching = state.prefetchCount > 0;
            if (options.onProgress) { try { options.onProgress(report); } catch (e) { /* ignore */ } }
            return report;
        });
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  THE FOCUS ITSELF — the chosen layers, whole or over one disc
     * ═══════════════════════════════════════════════════════════════════════ */

    /**
     * Decide what the 3D view may drape.
     *
     * focus = { scope: 'full' | 'disc',
     *           layers: [ { key, lidarKey?, defId?, label, plan? } ],
     *           key, lidarKey?, defId?, label,        // the first layer
     *           lat, lng, radiusKm, bounds?, mask? }  // disc only
     *   key      the dl2d key of the live 2D layer (what the mirror named it) —
     *            what dl2d://, the clip and the prepared tiles are addressed by
     *   lidarKey the LiDAR family key the mirror put on the item (`lidar.ro1m`)
     *            — what one-layer-at-a-time is decided by (js/lidar-3d-focus.js
     *            sends both; either may be the one that names a given item)
     *   defId    the registry definition, for a layer drawn from the registry
     *   mask     { lat, lng, radiusKm } — the disc every tile is clipped to
     *   bounds   [w, s, e, n] the raster source may load (computed here if absent)
     */
    function setLidarFocus(focus) {
        var next = focus && (focus.key || focus.lidarKey || focus.defId ||
            (Array.isArray(focus.layers) && focus.layers.length)) ? focus : null;
        if (next) {
            /* One decision, one shape: whatever the caller wrote (a single
             * layer, a list of them, with or without a disc) is normalised
             * here so the rest of the viewer reads `scope` + `layers`. */
            if (!Array.isArray(next.layers) || !next.layers.length) {
                next.layers = [{
                    key: next.key || null,
                    lidarKey: next.lidarKey || null,
                    defId: next.defId || null,
                    label: next.label || '',
                    plan: next.plan || null
                }];
            }
            /* The primary layer's ceiling travels on the focus too (the dialog
             * and the 3D bar read it there); keep the two ends of the same
             * number in step whichever one the caller wrote last. */
            if (next.plan && next.layers[0]) next.layers[0].plan = next.plan;
            next.scope = focusScope(next);
            if (next.scope === 'disc') {
                if (!next.mask && next.lat != null && next.lng != null && next.radiusKm) {
                    next.mask = { lat: Number(next.lat), lng: Number(next.lng), radiusKm: Number(next.radiusKm) };
                }
                if (!next.bounds && next.mask && MIRROR.disc) next.bounds = MIRROR.disc.bounds(next.mask);
            } else {
                /* Whole layer: no disc, so no bounds and no clipped rim — the
                 * layer is drawn exactly where the 2D map would draw it. */
                delete next.mask;
                delete next.bounds;
            }
            next.at = Date.now();
        }
        var changed = !sameFocus(state.focus, next);
        state.focus = next;
        if (next) state.lidarOff = false;
        if (changed) {
            /* The prepared tiles of the previous disc are of no use for the new
             * one, and neither is the prepared/live source of its layer. */
            Object.keys(state.primedLayer).forEach(function (url) { delete state.primedLayer[url]; });
            refreshFocusedSource();
        }
        if (state.open) syncLayers();
        refreshFocusRow();
        return state.focus;
    }

    function sameFocus(a, b) {
        if (!a || !b) return !a && !b;
        function signature(f) {
            /* Every chosen layer, and the prepared ceiling of each: a source
             * created for a z16 plan must be rebuilt (not silently kept) when
             * the plan reaches z18, or the cap would still be the old one. */
            var layers = focusLayers(f).map(function (layer) {
                var plan = layer.plan || {};
                return [layer.key || '', layer.lidarKey || '', layer.defId || '',
                    plan.zoomTo == null ? '' : plan.zoomTo].join('~');
            }).join('|');
            var m = f.mask || {};
            var ceiling = f.plan && f.plan.zoomTo != null ? f.plan.zoomTo : '';
            return [focusScope(f), layers, Number(m.lat), Number(m.lng), Number(m.radiusKm), ceiling].join('|');
        }
        return signature(a) === signature(b);
    }

    /** Do not drape any LiDAR layer in 3D (the user removed it from the bar). */
    function clearLidarFocus() {
        state.focus = null;
        state.lidarOff = true;
        Object.keys(state.primedLayer).forEach(function (url) { delete state.primedLayer[url]; });
        refreshFocusedSource();
        if (state.open) syncLayers();
        refreshFocusRow();
        return true;
    }

    function currentFocus() { return state.focus; }

    /**
     * Force the focused source to be rebuilt: its bounds and the clip of every
     * tile depend on the disc, and MapLibre caches both per source. Only the
     * sources that were marked as focused are touched — the rest of the deck is
     * none the wiser, so changing the LiDAR area does not re-download the map
     * underneath it.
     */
    function refreshFocusedSource() {
        Object.keys(state.rendered).forEach(function (id) {
            var status = state.status[id];
            if (!status || !status.focused) return;
            removeRendered(id);
        });
        refreshFocusOutline();
    }

    // Match both the live source layer and the exact selected 1 km circle.
    function photoInfoFor(layer, key) {
        var photo = root.DLPhotoFilter;
        var mask = focusMaskFor(key);
        return photo && typeof photo.info3d === 'function' && mask ? photo.info3d(layer, mask) : null;
    }

    function registerProtocols(maplibre) {
        if (state.protocols || !maplibre || typeof maplibre.addProtocol !== 'function') return;
        state.protocols = true;

        /* Layers the mirror found on the live 2D map. */
        maplibre.addProtocol('dl2d', function (params, abortController) {
            var match = String((params && params.url) || '').match(/^dl2d:\/\/([^/]+)\/(\d+)\/(\d+)\/(\d+)/);
            if (!match) return Promise.reject(new Error('[Map3D] malformed dl2d:// URL'));
            var key = decodeURIComponent(match[1]);
            var z = Number(match[2]);
            var x = Number(match[3]);
            var y = Number(match[4]);
            var templateUrl = String(params.url);
            var coords = { z: z, x: x, y: y };
            var layer = MIRROR.layerByKey(key);
            if (!layer) return Promise.reject(new Error('[Map3D] the 2D layer behind ' + key + ' is gone'));
            /* A historical map the user aligned in 2D: this tile is not the
             * upstream tile at (z,x,y), it is the window the offset covers.
             * Composed from the neighbours, so the sheet lands in 3D on the
             * exact same spot it has on the 2D map. Comes first: the prepared
             * disc, the photo filter and the plain fetch are all unshifted. */
            var tileShift = typeof MIRROR.parseShift === 'function' ? MIRROR.parseShift(templateUrl) : null;
            /* Spelled out here (not through hasShiftOf) so this handler stays
             * self-contained: the suite runs this block on its own. */
            var tileShiftOn = !!(tileShift && (tileShift.x || tileShift.y));
            if (tileShiftOn) {
                return shiftedTile(layer, templateUrl, coords, tileShift, abortController)
                    .then(function (bytes) {
                        return clipFocusedTile(key, templateUrl, bytes, coords)
                            .then(function (data) { return { data: data }; });
                    });
            }
            // Processed pixels must win over the raw prefetched 3D tiles.
            // The photo renderer already clips and applies the 2D opacity.
            if (photoInfoFor(layer, key)) {
                return root.DLPhotoFilter.tile3d(layer, focusMaskFor(key), z, x, y)
                    .then(function (data) { return { data: data }; });
            }
            /* Prepared by the LiDAR focus: no network, no rendering, no clip
             * work — the disc the user waited for is handed over as it is. */
            var prepared = primedOutput(templateUrl, pipelineSigFor(key, templateUrl));
            if (prepared) return Promise.resolve({ data: prepared });
            /* Outside the disc on purpose: not a hole, a decision. */
            if (focusExcludesTile(key, z, x, y)) return Promise.resolve({ data: MIRROR.disc.blankTile() });
            var url = MIRROR.tileUrlFor(layer, z, x, y);
            if (url) {
                var isWms = !!((layer.options && (layer.options.layers || layer.options.layer)) ||
                    /[?&](service=wms|request=getmap)/i.test(url));
                return fetchTile(url, abortController, { preferProxy: isWms }).then(function (tile) {
                    /* A proxy blank is an upstream error, not pixels: hand
                     * MapLibre the transparent tile for this frame but keep
                     * it out of the blend/clip/primed caches, so the next
                     * request asks the service again instead of serving the
                     * stored nothing for the rest of the session. */
                    if (tile.blank) return { data: MIRROR.disc.blankTile() };
                    return blendedTile(layer, url, tile.data).then(function (data) {
                        return clipFocusedTile(key, url, data, coords).then(function (bytes) { return { data: bytes }; });
                    });
                });
            }
            /* No URL: the layer draws its own tiles (canvas / custom plugin).
             * Ask the 2D layer for these pixels instead of re-implementing it. */
            if (typeof MIRROR.renderTile === 'function') {
                return renderedTile(layer, templateUrl, z, x, y, abortController).then(function (data) {
                    /* renderTile already repainted a CSS-blended layer, so only
                     * the disc clip is left to apply here. */
                    return clipFocusedTile(key, templateUrl, data, coords).then(function (bytes) { return { data: bytes }; });
                }).catch(function (error) {
                    /* A tile MapLibre cancelled — the camera zoomed past it — is
                     * not a failure to report. */
                    if (abortController && abortController.signal && abortController.signal.aborted) throw error;
                    pushError(key + ' could not draw tile ' + z + '/' + x + '/' + y + ': ' +
                        ((error && error.message) || error));
                    throw error;
                });
            }
            return Promise.reject(new Error('[Map3D] no per-tile URL for ' + key));
        });

        /* Registry fallback: country LiDAR builders that need a tile bbox. */
        maplibre.addProtocol('dl3d', function (params, abortController) {
            var match = String((params && params.url) || '').match(/^dl3d:\/\/([^/]+)\/(\d+)\/(\d+)\/(\d+)/);
            if (!match) return Promise.reject(new Error('[Map3D] malformed dl3d:// URL'));
            var defId = decodeURIComponent(match[1]);
            var z = Number(match[2]);
            var x = Number(match[3]);
            var y = Number(match[4]);
            var def = REGISTRY.get(defId);
            var templateUrl = String(params.url);
            var prepared = primedOutput(templateUrl, pipelineSigFor('def:' + defId, templateUrl));
            if (prepared) return Promise.resolve({ data: prepared });
            /* The country LiDAR products are def-backed (this source) but
             * draw their own tiles, so the dialog prepared their disc on
             * the canvas route — which stores under the dl2d:// deck key of
             * the live layer, not under this dl3d:// template. Without this
             * lookup the prepared disc was unreachable here: every tile was
             * fetched again live, and any hiccup in that second fetch left
             * the disc empty over the base map. The prepared bytes win;
             * the live builder below stays the fallback. */
            var focus = state.focus;
            /* The definition may be named by the focus as its id (`lidar.fr-mnh`,
             * which is what `_dlDefId` carries) or as the registry key the deck
             * uses (`def:lidar.fr-mnh`, which is what `_dlLidar` carries for a
             * module-built layer) — either way it is the same layer, and its
             * prepared disc is under the deck key. A disc can hold several
             * layers, so the matching one is looked up, not assumed first. */
            var focusLayer = focusLayers(focus).filter(function (layer) {
                return layer.defId === defId || layer.lidarKey === 'def:' + defId;
            })[0];
            if (focusLayer && focusLayer.key) {
                var deckUrl = 'dl2d://' + focusLayer.key + '/' + z + '/' + x + '/' + y;
                var fromDisc = primedOutput(deckUrl, pipelineSigFor(focusLayer.key, deckUrl));
                if (fromDisc) return Promise.resolve({ data: fromDisc });
            }
            if (focusExcludesTile('def:' + defId, z, x, y)) return Promise.resolve({ data: MIRROR.disc.blankTile() });
            var url = def ? REGISTRY.tileUrlAt(def, z, x, y) : '';
            if (!url) return Promise.reject(new Error('[Map3D] no per-tile URL for ' + match[1]));
            /* Proxied per-tile layers are rebuilt by the proxy from the same
             * definition (`?layer=…&m=<mode>`), never relayed URL by URL. */
            var proxyUrl = def ? REGISTRY.proxyTemplate(def, { time: REGISTRY.timeOf(def), mode: REGISTRY.modeOf(def, {}) }) : null;
            return fetchTile(url, abortController, { proxyUrl: proxyUrl }).then(function (tileData) {
                /* Same rule as the dl2d route: a proxy blank is served for
                 * this frame only and never reaches the clip cache. */
                if (tileData.blank) return { data: MIRROR.disc.blankTile() };
                return clipFocusedTile('def:' + defId, url, tileData.data, { z: z, x: x, y: y })
                    .then(function (bytes) { return { data: bytes }; });
            });
        });
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  DOM — the surface, the veil and the control bar
     * ═══════════════════════════════════════════════════════════════════════ */
    function leafletMap() { return root._dlMap || root.map || null; }

    function wrapper() {
        var el = document.getElementById('detectlab-map');
        return (el && el.parentNode) || null;
    }

    function ensureSurface() {
        if (surface) return surface;
        var host = wrapper();
        if (!host) return null;
        surface = document.createElement('div');
        surface.id = 'map3d-surface';
        surface.setAttribute('role', 'application');
        surface.setAttribute('aria-label', '3D terrain map');

        veil = document.createElement('div');
        veil.id = 'map3d-veil';
        veil.innerHTML =
            '<span class="m3d-ring" aria-hidden="true"></span>' +
            '<span class="m3d-veil-title"></span>' +
            '<span class="m3d-veil-detail"></span>' +
            '<span class="m3d-veil-actions">' +
            '<button type="button" class="m3d-veil-action" style="display:none"></button>' +
            /* The way out of a failure: without it the only exit was the 2D⇄3D
             * pill, which reads "3D" again after a failure and would simply
             * retry instead of returning to the map. */
            '<button type="button" class="m3d-veil-back" style="display:none"></button>' +
            '</span>';
        surface.appendChild(veil);
        host.appendChild(surface);

        veil.querySelector('.m3d-veil-action').addEventListener('click', function () {
            close();
            open();
        });
        veil.querySelector('.m3d-veil-back').addEventListener('click', function () {
            close();
        });

        /* Attribution of the layers the 2D map is showing: rasters also carry
         * theirs into MapLibre's own control, but vector/cluster/heat layers
         * have no source attribution slot, and “who made this data” must not
         * depend on the renderer. */
        attribution = document.createElement('div');
        attribution.id = 'map3d-sources';
        attribution.setAttribute('aria-live', 'polite');
        surface.appendChild(attribution);
        return surface;
    }

    var attribution = null;

    function syncAttribution() {
        if (!attribution) return;
        var seen = {};
        var list = [];
        state.mirror.items.forEach(function (item) {
            var text = String(item.attribution || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
            if (!text || seen[text]) return;
            seen[text] = true;
            list.push(text);
        });
        var heritage = root.DetectLabHeritage;
        if (heritage && heritage.snapshot3D) heritage.snapshot3D().forEach(function (group) {
            if (group.layers.length && group.credit && !seen[group.credit]) {
                seen[group.credit] = true;
                list.push(group.credit);
            }
        });
        var terrain = terrainSource();
        var terrainCredit = String(terrain.attribution || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        if (terrainCredit && !seen[terrainCredit]) {
            seen[terrainCredit] = true;
            /* The LiDAR archive's credits name every dataset it was built
             * from (151 of them): they are in MapLibre's own control — the ⓘ
             * button, where they scroll — and this always-visible line says
             * how many there are and where the list is. Never 18 KB of text
             * across the map. */
            var lidar = root.DetectLabLidar;
            var entries = state.lidar && state.lidar.ready && lidar && typeof lidar.status === 'function'
                ? (lidar.status().attributionEntries || 0) : 0;
            list.push(entries ? t('lidarCredits').replace('{n}', String(entries)) : terrainCredit);
        }
        var basemaps = root.DetectLabBasemaps;
        var liberty = basemaps && basemapKey() === 'osm' ? basemaps.source('osm') : null;
        if (liberty && liberty.attribution && !seen[liberty.attribution]) list.push(liberty.attribution);
        if (!list.length) { attribution.innerHTML = ''; return; }
        attribution.innerHTML = '<b>' + escapeHtml(t('attribution')) + ':</b> ' +
            escapeHtml(list.slice(0, 6).join(' · '));
    }

    function showVeil(mode, title, detail, actionLabel, backLabel) {
        if (!veil) return;
        surface.classList.remove('is-busy', 'is-error');
        if (mode) surface.classList.add(mode === 'error' ? 'is-error' : 'is-busy');
        veil.querySelector('.m3d-veil-title').textContent = title || '';
        veil.querySelector('.m3d-veil-detail').textContent = detail || '';
        var action = veil.querySelector('.m3d-veil-action');
        action.style.display = actionLabel ? '' : 'none';
        action.textContent = actionLabel || '';
        var back = veil.querySelector('.m3d-veil-back');
        back.style.display = backLabel ? '' : 'none';
        back.textContent = backLabel || '';
    }

    function hideVeil() {
        if (!surface) return;
        surface.classList.remove('is-busy', 'is-error');
    }

    /* ── a message that has to stay on screen ───────────────────────────────
     * The veil explains why the view could not open and then goes away. An
     * archive that cannot be read is different: the view opens (flat) and the
     * reason stays, in the user's words, until it is dismissed. */
    var notice = null;

    function ensureNotice() {
        if (notice || !surface) return notice;
        notice = document.createElement('div');
        notice.id = 'map3d-notice';
        notice.setAttribute('role', 'alert');
        notice.hidden = true;
        notice.innerHTML = '<span class="m3d-notice-text"></span>' +
            '<button type="button" class="m3d-notice-close">×</button>';
        notice.querySelector('.m3d-notice-close').addEventListener('click', function () { hideNotice(); });
        surface.appendChild(notice);
        return notice;
    }

    function showNotice(text) {
        var el = ensureNotice();
        if (!el) return;
        el.querySelector('.m3d-notice-text').textContent = String(text || '');
        el.querySelector('.m3d-notice-close').setAttribute('aria-label', t('dismiss'));
        el.hidden = false;
    }

    function hideNotice() {
        if (notice) notice.hidden = true;
    }

    /** A LiDAR archive failure, reported once per distinct message. */
    function reportLidarError(message) {
        var text = String(message || '');
        if (!text) return;
        pushError('LiDAR archive: ' + text);
        /* Said once per message: the first sync, a style reload and a failing
         * tile all reach this, and the console must not fill up with it. */
        if (state.lidarNotice === text) return;
        state.lidarNotice = text;
        console.error('[Map3D] LiDAR archive: ' + text);
        showNotice(t('lidarFailed') + ': ' + text);
    }

    /* ── the switch's anchor: Leaflet's bottom-left control column ───────────
     * In the installed PWA the 2D/3D switch heads the map's bottom-left
     * control column: it sits directly above whatever Leaflet stacks in that
     * corner (the compass, the PWA's Detect button). Leaflet stacks that
     * corner in flow and every environment moves it: the installed PWA rides
     * the home-indicator inset, and mobile-web fullscreen makes the corner
     * position:fixed above the browser bar. So the offset is measured rather
     * than guessed, and published on .map-wrapper — the box the switch and the
     * 3D bar are positioned against — as three custom properties that
     * css/map3d-terrain.css reads:
     *   --m3d-anchor-bottom  wrapper bottom → the corner's top edge + the gap
     *   --m3d-anchor-left    wrapper left   → the first control's left edge
     *   --m3d-stack-top      wrapper bottom → the switch's own top edge
     * The stylesheet keeps constants for the documented column as fallbacks,
     * so the switch is still placed correctly before the first measurement. */
    var LEAFLET_CORNER = '#detectlab-map .leaflet-bottom.leaflet-left';
    var ANCHOR_GAP = 8;                 /* px between the control column and the switch */
    var anchorWatched = false;
    var anchorQueued = false;
    var anchorTimer = null;
    var anchorAttempts = 0;

    /* Leaflet's own bottom-left corner: the stack the switch sits on. */
    function leafletCorner() {
        try {
            return (typeof document.querySelector === 'function') ? document.querySelector(LEAFLET_CORNER) : null;
        } catch (e) { return null; }
    }

    function queueAnchorSync() {
        if (anchorQueued) return;
        anchorQueued = true;
        var next = root.requestAnimationFrame || function (fn) { return root.setTimeout(fn, 16); };
        next(function () { anchorQueued = false; syncToggleAnchor(); syncAnalysisDock(); });
    }

    /* The dock is a sibling of .map-wrapper, not its child. Measure against
     * its real containing block, and use the highest visible 3D control so
     * wrapped/localised camera actions and safe-area lifts cannot overlap it. */
    function syncAnalysisDock() {
        var dock = document.getElementById('layerActionDock');
        if (!dock || !dock.style || typeof dock.style.setProperty !== 'function') return false;
        if (!document.body || !document.body.classList.contains('is-3d')) {
            dock.style.removeProperty('--m3d-analysis-dock-bottom');
            return false;
        }
        var parent = dock.offsetParent || dock.parentElement;
        if (!parent || typeof parent.getBoundingClientRect !== 'function') return false;
        var frame = parent.getBoundingClientRect();
        if (!frame.height) return false;
        var top = Infinity;
        [toggleGroup, bar].forEach(function (el) {
            if (!el || typeof el.getBoundingClientRect !== 'function') return;
            var rect = el.getBoundingClientRect();
            if (rect.height > 0 && rect.width > 0 && isFinite(rect.top)) top = Math.min(top, rect.top);
        });
        if (!isFinite(top)) return false; // Keep the CSS fallback until controls are laid out.
        var bottom = Math.max(0, Math.ceil(frame.bottom - top + ANCHOR_GAP));
        dock.style.setProperty('--m3d-analysis-dock-bottom', bottom + 'px');
        return true;
    }

    function watchAnalysisControl(element) {
        if (!element || typeof root.ResizeObserver !== 'function') return;
        try { new root.ResizeObserver(queueAnchorSync).observe(element); } catch (e) { /* optional */ }
    }

    /* Returns true once the corner has actually been measured. */
    function syncToggleAnchor() {
        var host = wrapper();
        /* A stub wrapper (the layout harnesses) has no CSSStyleDeclaration:
         * say “not measured” instead of throwing inside a boot retry. */
        if (!host || !host.style || typeof host.style.setProperty !== 'function' ||
            typeof host.style.removeProperty !== 'function') return false;
        var corner = leafletCorner();
        if (!corner || typeof corner.getBoundingClientRect !== 'function' ||
            typeof host.getBoundingClientRect !== 'function') {
            /* No Leaflet corner in this document (a bare layout harness, or the
             * map has not built it yet): drop the properties so the
             * stylesheet's fallbacks place the switch. */
            host.style.removeProperty('--m3d-anchor-bottom');
            host.style.removeProperty('--m3d-anchor-left');
            host.style.removeProperty('--m3d-stack-top');
            return false;
        }
        var hostBox = host.getBoundingClientRect();
        var cornerBox = corner.getBoundingClientRect();
        /* Nothing is laid out yet — keep the previous anchor rather than
         * publishing a zero that would drop the switch onto the corner. */
        if (!hostBox.height || !cornerBox.height) return false;
        var bottom = Math.round(hostBox.bottom - cornerBox.top + ANCHOR_GAP);
        var left = Math.round(cornerBox.left - hostBox.left);
        /* Align with the column's controls, not the corner box: the corner
         * itself starts at the map edge, but Leaflet insets every control
         * by its own left margin (css/leaflet.css, .leaflet-left
         * .leaflet-control) — measuring the corner would park the switch
         * one margin-width left of the compass/Detect column it heads.
         * The first VISIBLE control's edge is the column's edge; hidden
         * controls (display:none) measure zero and are skipped. */
        try {
            if (typeof corner.querySelectorAll === 'function') {
                var controls = corner.querySelectorAll('.leaflet-control');
                for (var ci = 0; ci < controls.length; ci++) {
                    var controlBox = controls[ci].getBoundingClientRect();
                    if (controlBox.width > 0 && controlBox.height > 0) {
                        left = Math.round(controlBox.left - hostBox.left);
                        break;
                    }
                }
            }
        } catch (e) { /* keep the corner's edge */ }
        var height = (toggleGroup && typeof toggleGroup.getBoundingClientRect === 'function')
            ? Math.round(toggleGroup.getBoundingClientRect().height) : 0;
        host.style.setProperty('--m3d-anchor-bottom', bottom + 'px');
        host.style.setProperty('--m3d-anchor-left', left + 'px');
        host.style.setProperty('--m3d-stack-top', (bottom + height) + 'px');
        return true;
    }

    function watchToggleAnchor() {
        if (anchorWatched) return;
        var host = wrapper();
        var corner = leafletCorner();
        if (!host || !corner) return;           /* startAnchorWatch() retries */
        anchorWatched = true;
        /* Every listener is optional: a layout harness may hand this module a
         * window or a document without one, and the anchor must still work. */
        if (typeof root.addEventListener === 'function') {
            root.addEventListener('resize', queueAnchorSync);
            root.addEventListener('orientationchange', queueAnchorSync);
        }
        if (typeof document.addEventListener === 'function') {
            document.addEventListener('fullscreenchange', queueAnchorSync);
        }
        /* The corner grows when a button joins the compass column, and the
         * wrapper is resized by the panels folding — none of which is a
         * window resize. */
        if (typeof root.ResizeObserver === 'function') {
            var observer = new root.ResizeObserver(queueAnchorSync);
            observer.observe(corner);
            observer.observe(host);
        }
        /* body.is-pwa (and the fullscreen classes) move the whole corner. */
        if (typeof root.MutationObserver === 'function' && document.body) {
            new root.MutationObserver(queueAnchorSync)
                .observe(document.body, { attributes: true, attributeFilter: ['class'] });
        }
        var map = leafletMap();
        if (map && typeof map.on === 'function') map.on('resize', queueAnchorSync);
    }

    function startAnchorWatch() {
        watchToggleAnchor();
        if (anchorWatched || anchorTimer) return;
        /* Leaflet builds its control corner as the map boots, so the first
         * measurement can easily run before it exists: retry briefly. */
        if (typeof root.setInterval !== 'function') { syncToggleAnchor(); return; }
        anchorTimer = root.setInterval(function () {
            anchorAttempts += 1;
            syncToggleAnchor();
            watchToggleAnchor();
            if (anchorWatched || anchorAttempts > 40) {
                root.clearInterval(anchorTimer);
                anchorTimer = null;
            }
        }, 250);
    }

    function ensureToggle() {
        if (toggleGroup) return toggleBtn;
        var host = wrapper();
        if (!host) return null;
        toggleGroup = document.createElement('div');
        toggleGroup.id = 'map3d-toggle-group';
        toggleGroup.className = 'm3d-toggle-group';

        toggleBtn = document.createElement('button');
        toggleBtn.id = 'map3d-toggle';
        toggleBtn.type = 'button';
        toggleBtn.innerHTML = '<span class="m3d-dot" aria-hidden="true"></span><span class="m3d-label"></span>';
        toggleBtn.addEventListener('click', function () { toggle(); });
        toggleGroup.appendChild(toggleBtn);

        refreshBtn = document.createElement('button');
        refreshBtn.id = 'map3d-refresh';
        refreshBtn.type = 'button';
        refreshBtn.title = t('refreshTitle');
        refreshBtn.setAttribute('aria-label', t('refreshTitle'));
        refreshBtn.setAttribute('aria-busy', 'false');
        refreshBtn.innerHTML = '<span class="m3d-refresh-icon" aria-hidden="true">↻</span>' +
            '<span class="m3d-refresh-count" aria-hidden="true" hidden></span>';
        refreshIcon = refreshBtn.querySelector('.m3d-refresh-icon');
        refreshCount = refreshBtn.querySelector('.m3d-refresh-count');
        refreshBtn.addEventListener('click', function () { refreshTiles(); });
        toggleGroup.appendChild(refreshBtn);

        refreshStatus = document.createElement('span');
        refreshStatus.id = 'map3d-refresh-status';
        refreshStatus.className = 'm3d-refresh-status';
        refreshStatus.setAttribute('role', 'status');
        refreshStatus.setAttribute('aria-live', 'polite');
        refreshStatus.setAttribute('aria-atomic', 'true');
        toggleGroup.appendChild(refreshStatus);

        host.appendChild(toggleGroup);
        watchAnalysisControl(toggleGroup);
        refreshToggle();
        /* Measure Leaflet's bottom-left corner and follow it: the switch's
         * slot in that column belongs to the stack's geometry. */
        syncToggleAnchor();
        startAnchorWatch();
        return toggleBtn;
    }

    // Use the same authoritative, expiry-aware predicate as other Premium
    // tools. Missing/loading auth and a failed check must never grant 3D.
    function hasPremiumAccess() {
        try { return typeof root._dlIsPremium === 'function' && !!root._dlIsPremium(); }
        catch (e) { return false; }
    }

    function syncPremiumAccess() {
        if (!hasPremiumAccess() && (state.open || map)) close();
        refreshToggle();
        queueAnchorSync();
    }

    function refreshToggle() {
        if (!toggleBtn) return;
        var premium = hasPremiumAccess();
        if (toggleGroup) toggleGroup.hidden = !premium;
        toggleBtn.disabled = !premium;
        toggleBtn.setAttribute('aria-disabled', premium ? 'false' : 'true');
        toggleBtn.querySelector('.m3d-label').textContent = state.open ? t('buttonOn') : t('button');
        toggleBtn.title = state.open ? t('buttonTitleOn') : t('buttonTitle');
        toggleBtn.setAttribute('aria-label', state.open ? t('buttonTitleOn') : t('buttonTitle'));
        toggleBtn.setAttribute('aria-pressed', state.open ? 'true' : 'false');
        if (refreshBtn && !refreshJob) {
            refreshBtn.title = t('refreshTitle');
            refreshBtn.setAttribute('aria-label', t('refreshTitle'));
        }
    }

    function ensureBar() {
        if (bar) return bar;
        var host = wrapper();
        if (!host) return null;
        bar = document.createElement('div');
        bar.id = 'map3d-bar';
        bar.innerHTML = [
            '<div class="m3d-head"><span>' + t('title') + '</span>',
            '<button type="button" class="m3d-collapse" title="Collapse" aria-expanded="true" aria-label="Toggle 3D controls">▾</button></div>',
            /* No basemap row: the terrain sheet's Raster Basemap mode and its
             * Sources ▸ Basemaps are the only base-layer control (the deck
             * follows the 2D basemap through the mirror).
             * No exaggeration / pitch / bearing sliders either: the camera is
             * moved by gestures only (drag to pan, right-drag or Ctrl+drag to
             * pitch and rotate, two fingers on touch, Shift+arrows on a
             * keyboard), and the DEM exaggeration is fixed at
             * CONFIG.terrain.exaggeration.
             * No duplicate LiDAR row in the bar either (desktop or PWA): the
             * expandable “LiDAR in 3D” window (#map3d-focus — minimized into
             * the shared bottom dock) already provides the status summary and
             * the same actions. */
            '<div class="m3d-actions">',
            '<button type="button" class="m3d-reset">' + t('reset') + '</button>',
            '<button type="button" class="m3d-north">↑ N</button>',
            '<button type="button" class="m3d-flat">2D ⤓</button>',
            /* The Animation window (terrain-viewer's Animation menu): an
             * icon-only video-camera button that slides the camera
             * animation panel up from the bottom-left corner of the 3D
             * view. (No globe toggle: the projection is fixed Mercator,
             * as in terrain-viewer's 3D mode; setGlobe() stays on the
             * public API but always answers false.) */
            '<button type="button" class="m3d-animation" aria-haspopup="dialog" aria-expanded="false" aria-controls="map3d-animation-window" title="' + t('animation') + '" aria-label="' + t('animation') + '">' + CAMERA_ICON + '</button>',
            '</div>',
            /* Two opacity controls of this view alone: the LiDAR archive's
             * hillshade over the basemap, and the basemap over the white
             * underbase. The 2D map's own sliders are never touched. */
            '<div class="m3d-layers">',
            '<label class="m3d-layer-row m3d-shade-row" hidden>',
            '<span class="m3d-layer-name">' + t('lidar') + '</span>',
            '<input type="range" class="m3d-shade-alpha" min="0" max="100" step="1" value="60">',
            '</label>',
            '<label class="m3d-layer-row m3d-base-row">',
            '<span class="m3d-layer-name">' + t('baseOpacity') + '</span>',
            '<input type="range" class="m3d-base-alpha" min="0" max="100" step="1" value="100">',
            '</label>',
            '</div>'
        ].join('');
        host.appendChild(bar);
        watchAnalysisControl(bar);

        /* Camera movement is gesture-only on the desktop website: there are no
         * pitch / bearing / exaggeration inputs to wire here. The remaining
         * action buttons are one-tap shortcuts, not sliders. */
        bar.querySelector('.m3d-reset').addEventListener('click', function () { resetView(true); });
        bar.querySelector('.m3d-north').addEventListener('click', function () {
            if (map) map.setBearing(0);
        });
        bar.querySelector('.m3d-flat').addEventListener('click', function () {
            if (map) map.easeTo({ pitch: 0, bearing: 0, duration: 400 });
        });
        bar.querySelector('.m3d-animation').addEventListener('click', function () { toggleAnimationWindow(); });
        bar.querySelector('.m3d-shade-alpha').addEventListener('input', function (event) {
            setLidarOpacity(Number(event.target.value) / 100);
        });
        bar.querySelector('.m3d-base-alpha').addEventListener('input', function (event) {
            setBasemapOpacity(Number(event.target.value) / 100);
        });
        refreshBarCopy();
        bar.querySelector('.m3d-collapse').addEventListener('click', function () {
            bar.classList.toggle('collapsed');
            var collapsed = bar.classList.contains('collapsed');
            bar.querySelector('.m3d-collapse').textContent = collapsed ? '▸' : '▾';
            bar.querySelector('.m3d-collapse').setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        });
        return bar;
    }

    /**
     * The 3D bar no longer renders a duplicate LiDAR status/actions box on
     * either desktop or PWA: the expandable “LiDAR in 3D” window
     * (#map3d-focus — minimized into the shared bottom dock) already owns
     * that state and its actions.
     * Keep the 3D disc outline synced whenever the focus changes.
     */
    function refreshFocusRow() {
        refreshFocusOutline();
    }

    function refreshBarCopy() {
        if (!bar) return;
        bar.querySelector('.m3d-head span').textContent = t('title');
        var reset = bar.querySelector('.m3d-reset');
        if (reset) { reset.textContent = t('reset'); reset.title = t('resetTitle'); }
        var animation = bar.querySelector('.m3d-animation');
        if (animation) {
            animation.title = t('animation');
            animation.setAttribute('aria-label', t('animation'));
        }
        refreshAnimationCopy();
        var shadeRow = bar.querySelector('.m3d-shade-row');
        if (shadeRow) {
            /* Nothing to fade without the archive — or with one that could
             * not be read: the row stays hidden. */
            var lidar = root.DetectLabLidar;
            var configured = !!(lidar && typeof lidar.isConfigured === 'function' && lidar.isConfigured());
            shadeRow.hidden = !(configured && !(state.lidar && state.lidar.error));
            shadeRow.title = t('lidarTitle');
            var shade = bar.querySelector('.m3d-shade-alpha');
            if (shade) shade.value = String(Math.round(state.lidarAlpha * 100));
        }
        var baseRow = bar.querySelector('.m3d-base-row');
        if (baseRow) {
            baseRow.title = t('baseOpacityTitle');
            var base = bar.querySelector('.m3d-base-alpha');
            if (base) base.value = String(Math.round(state.basemapAlpha * 100));
        }
        refreshFocusRow();
        refreshToggle();
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  CAMERA ANIMATION WINDOW
     * ═══════════════════════════════════════════════════════════════════════
     * The terrain-viewer Animation menu (js/tools-animation.js +
     * js/tools-animation-ui.js, mounted in the Tools sheet as a fold) also
     * lives here, in a sliding window over the 3D view: the same dark-glass
     * card as the LiDAR focus dialog, anchored bottom-left, with a
     * compact '−' minimize button in the header's top-right corner that
     * folds the body away. The bar's camera button toggles the whole
     * window. One engine serves both
     * mounts (see
     * js/tools-animation-ui.js), so the poses set in the sheet and here are
     * the same poses. The tools' files are fetched on first open only,
     * exactly like the sheet does (js/tools.js). */
    var ANIM_FILES = ['tools-store', 'tools-ui', 'tools-animation', 'tools-animation-ui'];
    var ANIM_VERSION = '20261224-drawing-window-pin';

    function ensureAnimationWindow() {
        if (animWindow) return animWindow;
        animWindow = document.createElement('div');
        animWindow.id = 'map3d-animation-window';
        animWindow.className = 'm3d-anim-window';
        animWindow.setAttribute('role', 'dialog');
        animWindow.setAttribute('aria-labelledby', 'map3d-animation-title');
        animWindow.hidden = true;
        animWindow.innerHTML =
            '<div class="m3d-anim-head">' +
            '<h2 id="map3d-animation-title" class="m3d-anim-title">' + t('animation') + '</h2>' +
            /* The minimize control is the compact '−' button at the header's
             * top-right corner (it reads '+' while collapsed): it folds the
             * body away, leaving just the title bar. */
            '<button type="button" class="m3d-anim-min" aria-expanded="true" aria-controls="map3d-animation-body">−</button>' +
            '</div>' +
            '<div id="map3d-animation-body" class="m3d-anim-body">' +
            /* initToolsAnimation fills this <details> with its own summary +
             * .tl-body; the summary stays hidden (the window header already
             * carries the title) and the details stays open. */
            '<details class="m3d-anim-fold" id="map3d-animation-fold" open></details>' +
            '</div>';
        document.body.appendChild(animWindow);
        animFold = animWindow.querySelector('#map3d-animation-fold');
        animWindow.querySelector('.m3d-anim-min').addEventListener('click', function () {
            setAnimationCollapsed(!animWindow.classList.contains('is-collapsed'));
        });
        refreshAnimationCopy();
        return animWindow;
    }

    function refreshAnimationCopy() {
        if (!animWindow) return;
        var title = animWindow.querySelector('.m3d-anim-title');
        if (title) title.textContent = t('animation');
        var min = animWindow.querySelector('.m3d-anim-min');
        if (min) {
            var collapsed = animWindow.classList.contains('is-collapsed');
            var label = t(collapsed ? 'animationExpand' : 'animationCollapse');
            min.title = label;
            min.setAttribute('aria-label', label);
            /* The corner glyph is the state: '−' while the body shows,
             * '+' while the window is folded to its title bar. */
            min.textContent = collapsed ? '+' : '−';
        }
        if (animUI && typeof animUI.translate === 'function') animUI.translate();
    }

    function setAnimationCollapsed(collapsed) {
        if (!animWindow) return;
        animWindow.classList.toggle('is-collapsed', collapsed);
        var body = animWindow.querySelector('.m3d-anim-body');
        if (body) body.hidden = collapsed;
        var min = animWindow.querySelector('.m3d-anim-min');
        if (min) min.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        refreshAnimationCopy();
    }

    function hideAnimationWindow() {
        if (animWindow) animWindow.hidden = true;
        var btn = bar && bar.querySelector('.m3d-animation');
        if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    function toggleAnimationWindow() {
        var win = ensureAnimationWindow();
        var opening = win.hidden;
        win.hidden = !opening;
        var btn = bar && bar.querySelector('.m3d-animation');
        if (btn) btn.setAttribute('aria-expanded', opening ? 'true' : 'false');
        if (!opening) return;
        setAnimationCollapsed(false);
        mountAnimationUI();
    }

    function loadAnimationUI() {
        if (root.DetectLabToolsUI && root.DetectLabToolsAnimation &&
            typeof root.initToolsAnimation === 'function') {
            return Promise.resolve();
        }
        if (animLoading) return animLoading;
        animLoading = new Promise(function (resolve, reject) {
            var left = ANIM_FILES.length;
            ANIM_FILES.forEach(function (name) {
                var script = document.createElement('script');
                /* Not async: the files are fetched together but run in the
                 * order they were added, which is their dependency order —
                 * the same contract as the sheet's loader (js/tools.js). */
                script.async = false;
                script.src = 'js/' + name + '.js?v=' + ANIM_VERSION;
                script.onload = function () { if (--left === 0) resolve(); };
                script.onerror = function () { reject(new Error('Could not load js/' + name + '.js')); };
                document.head.appendChild(script);
            });
        }).catch(function (error) {
            animLoading = null;
            throw error;
        });
        return animLoading;
    }

    function mountAnimationUI() {
        if (animUI) { animUI.sync(); return; }
        loadAnimationUI().then(function () {
            if (!animUI && animFold && typeof root.initToolsAnimation === 'function') {
                var ui = root.initToolsAnimation(animFold, {});
                /* initToolsAnimation hands back a no-op stub when its engine
                 * or UI helpers are missing; only a real mount (one carrying
                 * the shared engine) is kept, so the next open can retry. */
                if (ui && ui.engine) animUI = ui;
            }
            if (animUI) animUI.sync();
        }).catch(function () { /* the tools could not be fetched; the window keeps its empty fold */ });
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  CAMERA
     * ═══════════════════════════════════════════════════════════════════════ */
    function cameraPitch() { return map && map.getPitch ? map.getPitch() : (CONFIG.camera.pitch || 0); }
    function cameraBearing() { return map && map.getBearing ? map.getBearing() : 0; }

    /*
     * THE BEARING HAND-OFF — the two engines turn in opposite directions.
     *
     * MapLibre's bearing is counter-clockwise from north (+30° shows north
     * up-LEFT). Leaflet's map pane is turned with CSS rotate(+30deg), which is
     * clockwise (north up-RIGHT; js/map-rotate.js). Copying the number across
     * made every 2D ⇄ 3D hand-off MIRROR the map: a 2D map at +30° entered 3D
     * at −30° on screen, and on return came back at +30° the other way round,
     * so the whole 2D map — and the LiDAR disc drawn on it — swung about the
     * pivot. The 2D number is the one the app speaks everywhere (the Leaflet
     * bearing, the compass, the tests), so the 3D side converts at the edge:
     * the two bearings are each other's negation.
     */
    function bearingFlip(deg) {
        var value = -(Number(deg) || 0);
        return value === 0 ? 0 : value;     /* never −0 */
    }

    /** Centre/zoom/bearing of the 2D map (source of truth when 3D opens).
     *  The bearing returned is MapLibre's (the camera is handed to it). */
    function cameraFrom2D() {
        var lmap = leafletMap();
        var c = CONFIG.camera || {};
        if (!lmap) return { center: [12, 51], zoom: 3, bearing: 0 };
        var center = lmap.getCenter();
        var bearing = 0;
        try { if (typeof lmap.getBearing === 'function') bearing = bearingFlip(lmap.getBearing()); } catch (e) { bearing = 0; }
        return {
            center: [center.lng, center.lat],
            zoom: lmap.getZoom(),
            bearing: bearing,
            pitch: c.pitch
        };
    }

    /*
     * Leaflet's public stop() cancels pan/flyTo frames, but it does not finish
     * an animated CSS zoom. That zoom owns a delayed _onZoomTransitionEnd()
     * callback (250 ms); if we replace the view while it is pending, the late
     * callback can restore the old center/zoom and make vector overlays such
     * as the country border jump after returning from 3D. Settle the old view
     * before handing the MapLibre camera back.
     */
    function settleLeafletMotion(lmap) {
        if (!lmap) return;
        try {
            if (typeof lmap.stop === 'function') lmap.stop();
        } catch (e) { /* keep the 2D/3D hand-off available */ }
        if (!lmap._animatingZoom || typeof lmap._onZoomTransitionEnd !== 'function') return;
        try {
            lmap._onZoomTransitionEnd();
        } catch (e) { /* a transition cleanup must never block closing 3D */ }
    }

    /** Push the 3D camera back to Leaflet (called when 3D closes). */
    function cameraTo2D() {
        var lmap = leafletMap();
        if (!lmap || !map) return;
        settleLeafletMotion(lmap);
        try {
            var center = map.getCenter();
            if (typeof lmap.setBearing === 'function' && map.getBearing) {
                /* MapLibre counts the bearing the other way: see bearingFlip. */
                lmap.setBearing(bearingFlip(map.getBearing()), { noMove: true });
            }
            lmap.setView([center.lat, center.lng], map.getZoom(), { animate: false });
        } catch (e) {
            /* never break the 2D map because of a view hand-off */
        }
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  CAMERA — the disc the user prepared is what they get to see
     * ═══════════════════════════════════════════════════════════════════════ */

    /**
     * The zoom at which the whole disc fits the viewport.
     *
     * The disc is the promise of the focus dialog (“this is the LiDAR you will
     * get in 3D”), so it has to be on screen when 3D opens — unless the 2D view
     * already shows it, in which case the camera is left exactly where the user
     * left it (`focusCamera` below is the judge).
     */
    function focusFitZoom(focus) {
        if (!focus) return null;
        var disc = focus.mask || focus;
        var radiusKm = Number(disc.radiusKm);
        if (!(radiusKm > 0)) return null;
        var host = wrapper();
        var width = (host && host.clientWidth) || 1024;
        var height = (host && host.clientHeight) || 768;
        /* The disc's diameter must fit the smaller viewport side, leaving a
         * margin so the outline and its surroundings are visible too. */
        var side = Math.max(160, Math.min(width, height) * 0.78);
        var metresPerPixel = (radiusKm * 2000) / side;
        /* Ground metres per pixel of a 256 px Web-Mercator tile at zoom 0. */
        var atZoomZero = 156543.03392804097 * Math.cos(Number(disc.lat) * Math.PI / 180);
        var zoom = Math.log2(atZoomZero / metresPerPixel);
        /* The disc frames the layer that owns it; with several layers on one
         * disc the first is the one the camera fits to. */
        var fitLayer = focusLayers(focus)[0] || {};
        var layer = fitLayer.key ? MIRROR.layerByKey(fitLayer.key) : null;
        if (!layer && fitLayer.lidarKey) layer = MIRROR.layerByKey(fitLayer.lidarKey);
        var ceiling = 20;
        try {
            if (layer && layer.options) {
                ceiling = Number(layer.options.maxNativeZoom || layer.options.maxZoom || 20);
            }
        } catch (e) { ceiling = 20; }
        return Math.max(0, Math.min(ceiling, zoom));
    }

    function focusCamera(cam) {
        var focus = state.focus;
        if (!focus || !focus.mask) return cam;      /* a whole-layer focus never moves the camera */
        if (state.lidarOff) return cam;
        // If none of the LiDAR layers the focus was prepared for is still active in
        // 2D, do not teleport to the stale disc — the user disabled those layers
        // (or the whole LiDAR group) and is now trying to view a different location.
        if (root.DetectLabLidar3D && typeof root.DetectLabLidar3D.activeLayers === 'function') {
            try {
                var activeForFocus = root.DetectLabLidar3D.activeLayers();
                if (!activeForFocus || activeForFocus.length === 0) return cam;
                var stillThere = focusLayers(focus).some(function (layer) {
                    return activeForFocus.some(function (ent) {
                        if (layer.key && (ent.key === layer.key || ent.lidarKey === layer.key)) return true;
                        if (layer.lidarKey && (ent.lidarKey === layer.lidarKey || ent.key === layer.lidarKey)) return true;
                        if (layer.defId && (ent.defId === layer.defId || ent.lidarKey === 'def:' + layer.defId)) return true;
                        if (layer.lidarKey && ent.defId && layer.lidarKey === 'def:' + ent.defId) return true;
                        return false;
                    });
                });
                if (!stillThere) return cam;
            } catch (e8) {}
        }
        var fit = focusFitZoom(focus);
        if (fit == null) return cam;
        var lmap = leafletMap();
        var alreadyVisible = false;
        try {
            if (lmap && typeof lmap.getBounds === 'function' && focus.bounds) {
                var view = lmap.getBounds();
                var corner0 = [focus.bounds[1], focus.bounds[0]];
                var corner1 = [focus.bounds[3], focus.bounds[2]];
                alreadyVisible = view.contains(corner0) && view.contains(corner1) &&
                    Number(lmap.getZoom()) >= fit;
            }
        } catch (e) { alreadyVisible = false; }
        if (alreadyVisible) return cam;
        return {
            center: [(focus.bounds[0] + focus.bounds[2]) / 2, (focus.bounds[1] + focus.bounds[3]) / 2],
            zoom: fit,
            bearing: cam.bearing,
            pitch: cam.pitch == null ? CONFIG.camera.pitch : cam.pitch
        };
    }

    function resetView(animate) {
        var cam = cameraFrom2D();
        if (!map) return;
        map.easeTo({
            center: cam.center,
            zoom: cam.zoom,
            bearing: cam.bearing,
            pitch: CONFIG.camera.pitch,
            duration: animate ? 500 : 0
        });
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  STYLE — background + DEM + sky
     * -----------------------------------------------------------------------
     *  The base map is NOT defined here: it is one of the layers the mirror
     *  finds on the 2D map, so switching the 2D basemap switches the 3D one.
     *  A registry base layer is only added when the mirror saw no basemap at
     *  all (e.g. the 2D map is still booting).
     * ═══════════════════════════════════════════════════════════════════════ */
    /* The DEM this session draws with: the configured provider, or the
     * fallback when that one cannot be reached (resolveTerrain, on open). */
    function terrainSource() { return state.dem || REGISTRY.terrainSource(); }

    /** The DEM descriptor of a LiDAR archive that could not be read: no tiles,
     *  so no terrain — and the reason, which the view shows. */
    function unavailableLidar(message) {
        return {
            id: LIDAR_TERRAIN_SOURCE,
            provider: 'lidar-pmtiles',
            label: 'LiDAR PMTiles',
            tiles: [],
            encoding: 'terrarium',
            tileSize: 512,
            minzoom: 0,
            maxzoom: 0,
            attribution: '',
            requiresKey: null,
            missingKey: false,
            unavailable: true,
            error: message
        };
    }

    /**
     * Which DEM provider to open with.
     *
     * With a LiDAR archive configured (js/lidar-source.js) that archive IS
     * the elevation model: its header is read here, and nothing else is
     * probed.
     *
     * Otherwise: World hillshade (the default) is a SPARSE pyramid: tiles it does
     * not have answer 404, which is normal — MapLibre stands in with the
     * parent tile. A host that cannot be reached at all is different: every
     * request fails, the DEM never loads and the map stays flat for good.
     * One probe of the provider's z0 tile tells the two apart before the
     * style is built; a network failure (or a 5xx / 401 / 403) switches the
     * session to config.terrain.fallback. The probe runs while the SDK
     * downloads.
     */
    function resolveTerrain() {
        var lidar = root.DetectLabLidar;
        if (lidar && typeof lidar.isConfigured === 'function' && lidar.isConfigured()) {
            /* The LiDAR archive IS this view's elevation model, and World hillshade
             * is never the fallback for it: a storage backend that cannot serve
             * byte ranges, an expired token or a missing file is reported as it
             * is, and the view opens flat. The header is read while the rest of
             * the view is being built — the zoom range and the bounds come from
             * it, nothing is assumed. */
            state.lidar = { ready: false, error: null, missingTiles: 0 };
            var session = state.lidar;
            var generation = openGeneration;
            var headerDone = null;
            return loadMapLibre().then(function (maplibre) {
                if (!lidar.register(maplibre || root.maplibregl)) {
                    throw new Error('The pmtiles library (js/vendor/pmtiles.js) is not loaded.');
                }
                /* Bounded: a header request that never answers must not
                 * hold the 3D view hostage (the endless “Se descarcă
                 * MapLibre GL și modelul de elevație” veil). On timeout the
                 * error branch below opens the view flat and says why. */
                headerDone = Promise.all([lidar.header(), lidar.attribution()]);
                var timedOut = new Promise(function (resolve, reject) {
                    root.setTimeout(function () {
                        reject(new Error('Timed out reading the LiDAR archive header after 10000ms'));
                    }, 10000);
                });
                return Promise.race([headerDone, timedOut]);
            }).then(function () {
                state.lidar.ready = true;
                state.dem = lidar.terrainSource();
                return state.dem;
            }, function (error) {
                var message = String((error && error.message) || error);
                state.lidar.error = message;
                state.dem = unavailableLidar(message);
                /* On screen as soon as it is known, while the map is still
                 * being built — the view opens flat, and says why. */
                reportLidarError(message);
                /* The timeout only stops gating the opening — it does not
                 * abandon the header. Archive storage can answer slowly
                 * (cold tier, far region): when the header does land, this
                 * session still gains its LiDAR terrain and hillshade
                 * instead of staying flat until the view is reopened.
                 * Guarded by the session object and the open generation,
                 * so a header landing after close/reopen cannot touch the
                 * new session. */
                if (headerDone) headerDone.then(function () {
                    if (state.lidar !== session || !state.open || generation !== openGeneration || session.ready) return;
                    session.ready = true;
                    session.error = null;
                    state.dem = lidar.terrainSource();
                    if (state.lidarNotice === message) {
                        state.lidarNotice = null;
                        hideNotice();
                    }
                    applyResolvedTerrain();
                }, function (lateError) {
                    if (state.lidar !== session || !state.open || generation !== openGeneration || session.ready) return;
                    var lateMessage = String((lateError && lateError.message) || lateError);
                    session.error = lateMessage;
                    state.dem = unavailableLidar(lateMessage);
                    reportLidarError(lateMessage);
                });
                return state.dem;
            });
        }
        var ts = REGISTRY.terrainSource();
        state.dem = ts;
        var cfg = REGISTRY.config().terrain || {};
        var name = cfg.fallback;
        var providers = REGISTRY.TERRAIN_PROVIDERS || {};
        var preset = name && name !== ts.provider ? providers[name] : null;
        if (!ts.tiles.length || ts.missingKey || !preset || preset.requiresKey) return Promise.resolve(ts);
        return probeDem(ts.tiles[0]).then(function (reachable) {
            if (reachable) return ts;
            var key = cfg.key || cfg.maptilerKey || '';
            var tiles = (preset.tiles || []).map(function (template) {
                return String(template).replace(/\{key\}/g, encodeURIComponent(key));
            });
            if (!tiles.length) return ts;
            state.dem = {
                id: ts.id,
                provider: name,
                label: preset.label,
                tiles: tiles,
                encoding: preset.encoding,
                tileSize: preset.tileSize,
                minzoom: preset.minzoom,
                maxzoom: preset.maxzoom,
                attribution: preset.attribution || '',
                requiresKey: null,
                missingKey: false
            };
            pushError('terrain provider ' + ts.provider + ' is unreachable — using ' + name);
            return state.dem;
        });
    }

    /**
     * Apply the resolved DEM to the already-open map — terrain-viewer's
     * applyTerrain pattern: the map is created and shown without waiting
     * for the elevation model, and the terrain is set when its source
     * shows up. The style may have been built with the registry DEM (or
     * none, while the LiDAR header was still in flight); when
     * resolveTerrain() settles, this switches the terrain source (and
     * the LiDAR hillshade layer) to the resolved one without rebuilding
     * the map. Idempotent: a no-op when the wanted source is already
     * the terrain's.
     */
    function applyResolvedTerrain() {
        if (!map || !state.open) return;
        try {
            var lidar = root.DetectLabLidar;
            var perf = REGISTRY.config().perf || {};
            var mobileCap = isFinite(perf.mobileMaxTerrainZoom) ? perf.mobileMaxTerrainZoom : null;
            var lidarReady = !!(lidar && typeof lidar.sourceSpec === 'function' &&
                state.lidar && state.lidar.ready);
            var wantedId = null, spec = null, ts = terrainSource();
            if (lidarReady) {
                var raw = lidar.sourceSpec();
                spec = Object.assign({}, raw, {
                    maxzoom: isMobile() && mobileCap != null ? Math.min(raw.maxzoom, mobileCap) : raw.maxzoom
                });
                wantedId = LIDAR_TERRAIN_SOURCE;
            } else if (ts && ts.tiles && ts.tiles.length && !ts.missingKey) {
                spec = {
                    type: 'raster-dem', tiles: ts.tiles, tileSize: ts.tileSize || 256,
                    encoding: ts.encoding || 'terrarium',
                    minzoom: isMobile() ? 0 : ts.minzoom,
                    maxzoom: isMobile() && mobileCap != null ? Math.min(ts.maxzoom, mobileCap) : ts.maxzoom,
                    attribution: ts.attribution || ''
                };
                wantedId = ts.id;
            }
            var current = (typeof map.getTerrain === 'function') ? map.getTerrain() : null;
            if (!wantedId) {
                if (current && typeof map.setTerrain === 'function') map.setTerrain(null);
                if (map.getLayer && map.getLayer(LIDAR_SHADE_LAYER)) map.removeLayer(LIDAR_SHADE_LAYER);
                refreshBarCopy();
                return;
            }
            var existing = null;
            try { existing = map.getSource(wantedId); } catch (e) { existing = null; }
            var tilesChanged = !existing ||
                JSON.stringify(existing.tiles || []) !== JSON.stringify(spec.tiles || []);
            if (!current || current.source !== wantedId || tilesChanged ||
                current.exaggeration !== state.exaggeration) {
                if (existing && tilesChanged) {
                    try { map.removeSource(wantedId); } catch (e) { /* replaced below */ }
                    existing = null;
                }
                if (!existing) map.addSource(wantedId, spec);
                if (typeof map.setTerrain === 'function') {
                    map.setTerrain({ source: wantedId, exaggeration: state.exaggeration });
                }
                /* The source the terrain just left, if nothing uses it. */
                var oldId = current && current.source;
                if (oldId && oldId !== wantedId && typeof map.removeSource === 'function') {
                    try {
                        var stillUsed = (map.getStyle().layers || []).some(function (l) { return l.source === oldId; });
                        if (!stillUsed) map.removeSource(oldId);
                    } catch (e) { /* keep it */ }
                }
            }
            if (lidarReady) {
                if (!map.getLayer(LIDAR_SHADE_LAYER)) {
                    map.addLayer({
                        id: LIDAR_SHADE_LAYER, type: 'hillshade', source: wantedId,
                        layout: { visibility: state.lidarOn && state.lidarAlpha > 0 ? 'visible' : 'none' },
                        paint: lidarHillshadePaint(state.lidarAlpha)
                    });
                    state.lidarPaintKey = null;
                    state.lidarShape = shadeShape(lidarHillshadePaint(state.lidarAlpha));
                }
            } else if (map.getLayer && map.getLayer(LIDAR_SHADE_LAYER)) {
                map.removeLayer(LIDAR_SHADE_LAYER);
            }
            scheduleSync();
            refreshBarCopy();
        } catch (e) {
            pushError('terrain: ' + String((e && e.message) || e));
        }
    }

    /** Can the DEM host be reached at all? (404 is an answer: see resolveTerrain.) */
    function probeDem(template) {
        var doFetch = (root && typeof root.fetch === 'function' ? root.fetch : null) ||
            (typeof fetch === 'function' ? fetch : null);
        var url = String(template || '').replace(/\{z\}/g, '0').replace(/\{x\}/g, '0').replace(/\{y\}/g, '0');
        if (!doFetch || !/^https?:\/\//.test(url)) return Promise.resolve(true);
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var timer = root.setTimeout(function () { if (controller) controller.abort(); }, 6000);
        var done = function (ok) { root.clearTimeout(timer); return ok; };
        try {
            return doFetch.call(root, url, {
                signal: controller ? controller.signal : undefined,
                credentials: 'omit'
            }).then(function (response) {
                /* Only the status is wanted: do not pull the tile's body. */
                try { if (response.body && typeof response.body.cancel === 'function') response.body.cancel(); } catch (e) { /* ignore */ }
                var status = Number(response.status) || 0;
                return done(status < 500 && status !== 401 && status !== 403);
            }, function () { return done(false); });
        } catch (e) {
            return Promise.resolve(done(false));
        }
    }

    /**
     * @param {object} maplibre resolved SDK namespace (unused — kept for the tests)
     * @param {boolean} safeMode drop everything that is decoration, not map:
     *        the sky costs an extra render pass and its own render target,
     *        which is the first thing to shed when a device is too tight on
     *        GPU memory to open 3D at all. The DEM stays — the relief is the
     *        reason 3D exists.
     */
    /**
     * The paint of the LiDAR hillshade (MapLibre's native `hillshade` layer).
     *
     * The opacity is the alpha of the shadow and highlight colours — a
     * hillshade layer has no opacity of its own — so the slider below it is an
     * independent control: 0 % draws nothing, 100 % is the full relief.
     *
     * This is the view's own relief, for when the Hillshade row is off. With
     * the row on, the paint is the row's (wantedShadePaint): the same rules
     * the reference applies to its hillshade layer.
     */
    function lidarHillshadePaint(alpha) {
        var a = Number(alpha);
        if (!isFinite(a)) a = 0;
        a = Math.max(0, Math.min(1, a));
        return {
            'hillshade-method': 'combined',
            'hillshade-illumination-direction': 315,
            'hillshade-illumination-altitude': 45,
            'hillshade-exaggeration': 1,
            'hillshade-shadow-color': 'rgba(0,0,0,' + a + ')',
            'hillshade-highlight-color': 'rgba(255,255,255,' + a + ')',
            'hillshade-illumination-anchor': 'map'
        };
    }

    function buildStyle(maplibre, safeMode) {
        var ts = terrainSource();
        var cfg = REGISTRY.config();
        var lidar = root.DetectLabLidar;
        var lidarReady = !!(lidar && typeof lidar.sourceSpec === 'function' && state.lidar && state.lidar.ready);
        var style = {
            version: 8,
            sources: {},
            /* Fixed Mercator, as in terrain-viewer's 3D mode: no globe
             * projection in this view (see the state note above). */
            projection: { type: 'mercator' },
            layers: [
                { id: 'm3d-background', type: 'background', paint: { 'background-color': '#0a1526' } },
                /* Solid white under the basemap layers: at 0 % basemap opacity
                 * the sphere is white. The space around the globe is the sky's,
                 * and stays dark. */
                { id: UNDERBASE_LAYER, type: 'background', paint: { 'background-color': '#ffffff' } },
                /* White over the basemap, under the LiDAR relief: this view's
                 * own basemap opacity (applyBasemapAlpha). */
                { id: BASEMAP_VEIL_LAYER, type: 'background', paint: { 'background-color': '#ffffff', 'background-opacity': 0 } }
            ]
        };

        if (lidarReady) {
            /* One source, one shared PMTiles instance: the terrain drapes the
             * deck on it and the hillshade layer reads the same tiles (two
             * sources would download every DEM tile twice). Zoom range and
             * bounds are the header's; on a phone the zoom is capped like any
             * other terrain source. */
            var spec = lidar.sourceSpec();
            style.sources[LIDAR_TERRAIN_SOURCE] = Object.assign({}, spec, {
                maxzoom: isMobile() ? Math.min(spec.maxzoom, cfg.perf.mobileMaxTerrainZoom) : spec.maxzoom
            });
            style.terrain = { source: LIDAR_TERRAIN_SOURCE, exaggeration: state.exaggeration };
            style.layers.push({
                id: LIDAR_SHADE_LAYER,
                type: 'hillshade',
                source: LIDAR_TERRAIN_SOURCE,
                layout: { visibility: state.lidarOn && state.lidarAlpha > 0 ? 'visible' : 'none' },
                paint: lidarHillshadePaint(state.lidarAlpha)
            });
            state.lidarPaintKey = null;
            state.lidarShape = shadeShape(lidarHillshadePaint(state.lidarAlpha));
        } else if (ts.tiles.length && !ts.missingKey) {
            /* DEM — the terrain's own raster-dem source. */
            style.sources[ts.id] = {
                type: 'raster-dem',
                tiles: ts.tiles,
                tileSize: ts.tileSize || 256,
                encoding: ts.encoding || 'terrarium',
                minzoom: isMobile() ? 0 : ts.minzoom,
                maxzoom: isMobile() ? Math.min(ts.maxzoom, cfg.perf.mobileMaxTerrainZoom) : ts.maxzoom,
                attribution: ts.attribution || ''
            };
            style.terrain = { source: ts.id, exaggeration: state.exaggeration };
        }

        if (cfg.sky && cfg.sky.enabled && !safeMode) {
            style.sky = Object.assign({}, cfg.sky.paint || {});
        }
        return style;
    }

    /** The projection the view wants (always Mercator — no globe in 3D),
     * re-asserted after every style change, so a style reload that carried
     * a globe projection back in is put right at once. */
    function applyProjection() {
        if (!map || typeof map.setProjection !== 'function') return false;
        var wanted = 'mercator';
        var current = typeof map.getProjection === 'function' ? map.getProjection() : null;
        if (current && current.type === wanted) return true;
        try {
            map.setProjection({ type: wanted });
            return true;
        } catch (e) {
            pushError('projection: ' + String((e && e.message) || e));
            return false;
        }
    }

    /**
     * The paint the LiDAR hillshade layer should have.
     *
     * With the Hillshade row drawing a LiDAR layer, it is the row's own:
     * method, direction, altitude, exaggeration, colours — the reference's
     * computeHillshadePaint over DetectLab's settings (js/terrain-gl.js
     * hillshadePaint), with this view's opacity as the alpha of the colours.
     * The 3D relief is then the same relief the 2D map shows, under the same
     * light. With the row off, it is the view's own (lidarHillshadePaint).
     */
    function wantedShadePaint() {
        var gl = root.DLTerrainGL;
        if (state.hillshade && gl && typeof gl.hillshadePaint === 'function') {
            try { return gl.hillshadePaint(state.hillshade, state.lidarAlpha); } catch (e) { /* the default below */ }
        }
        return lidarHillshadePaint(state.lidarAlpha);
    }
    /** Scalar ⇄ array paint values cannot be interpolated into each other:
     *  the reference keys its layer on them (MapLayers.tsx) and builds it
     *  again when they change. */
    function shadeShape(paint) {
        return JSON.stringify(
            [paint['hillshade-highlight-color'], paint['hillshade-shadow-color'], paint['hillshade-method'] || ''].map(function (v) {
                return Array.isArray(v) ? 'a' + v.length : typeof v;
            })
        ) + JSON.stringify(Object.keys(paint).sort());
    }
    function remountShade(paint, visible) {
        var order = typeof map.getLayersOrder === 'function' ? map.getLayersOrder() : [];
        var at = order.indexOf(LIDAR_SHADE_LAYER);
        map.removeLayer(LIDAR_SHADE_LAYER);
        map.addLayer({
            id: LIDAR_SHADE_LAYER,
            type: 'hillshade',
            source: LIDAR_TERRAIN_SOURCE,
            layout: { visibility: visible ? 'visible' : 'none' },
            paint: paint
        }, at >= 0 ? order[at + 1] : undefined);
    }
    /**
     * A draped layer is drawn into the terrain tiles' textures, and those are
     * kept while the layer ids, the sources and the zoom stay the same: the
     * fingerprint of a stack holds no paint (MapLibre 6.22). MapLibre drops
     * every texture on a style event, which a paint write is — this makes it
     * certain and immediate, and where the map does not expose it the layer
     * is rebuilt instead (a style change too).
     */
    function dropDraped() {
        var manager = map.terrain && map.terrain.tileManager;
        if (!manager || typeof manager.releaseAllRTT !== 'function') return false;
        try {
            manager.releaseAllRTT();
            return true;
        } catch (e) {
            return false;
        }
    }
    /** The LiDAR hillshade layer's paint, written only when it changed. */
    function applyLidarPaint() {
        if (!map || !map.getLayer(LIDAR_SHADE_LAYER)) return;
        /* Mobile with the Hillshade row on: the hillshade is the row's, inside
         * its 1 km area (js/viz-area-3d.js). The view's own relief would
         * shade everything around it, so it is hidden. */
        var limited = !!(root.DLVizArea && root.DLVizArea.current() &&
            root.DetectLabVisualization && root.DetectLabVisualization.isHillshadeOn &&
            root.DetectLabVisualization.isHillshadeOn());
        var visible = state.lidarOn && state.lidarAlpha > 0 && !limited;
        var paint = wantedShadePaint();
        var key = (visible ? '1' : '0') + '|' + JSON.stringify(paint);
        if (key === state.lidarPaintKey) return;
        var shape = shadeShape(paint);
        try {
            if (shape !== state.lidarShape) {
                /* Another shape: the layer is built again — which is a style
                 * change, and a style change drops every draped texture. */
                remountShade(paint, visible);
            } else {
                map.setLayoutProperty(LIDAR_SHADE_LAYER, 'visibility', visible ? 'visible' : 'none');
                Object.keys(paint).forEach(function (name) {
                    if (JSON.stringify(map.getPaintProperty(LIDAR_SHADE_LAYER, name)) === JSON.stringify(paint[name])) return;
                    map.setPaintProperty(LIDAR_SHADE_LAYER, name, paint[name]);
                });
                if (typeof map.getTerrain === 'function' && map.getTerrain() && !dropDraped()) remountShade(paint, visible);
            }
            state.lidarPaintKey = key;
            state.lidarShape = shape;
        } catch (e) { /* the style is reloading: the next pass writes it again */ }
    }
    /**
     * The Hillshade row's settings (js/terrain-gl.js, for
     * js/visualization-modes.js): while the row draws a LiDAR layer, the 3D
     * relief is lit by the row's light. Null when the row is off: the view's
     * own relief is drawn, as before.
     */
    function applyHillshade(shade) {
        state.hillshade = shade && typeof shade === 'object' ? shade : null;
        applyLidarPaint();
        return state.hillshade;
    }

    /** The basemap key the 2D map is showing — null when the 2D stack is
     *  not in charge (a page without js/map-app.js's basemap). */
    function basemapKey() {
        if (typeof root.getArcgisBasemap !== 'function') return null;
        try { return root.getArcgisBasemap(); } catch (e) { return null; }
    }
    /** What a basemap tile means can change without the layer changing (a
     *  date): the layer's revision says so, the mirror's signature cannot. */
    function basemapRevision() {
        var layer = root._satLayer;
        return layer && layer._dlRev != null ? layer._dlRev : 0;
    }

    /** The 2D basemap the mirror found (lowest raster below z 500). */
    function mirroredBaseItem() {
        var bases = state.mirror.items.filter(function (item) {
            return item.kind === 'raster' && item.z < 500 && !item.isOverlay;
        });
        bases.sort(function (a, b) { return a.z - b.z; });
        return bases[0] || null;
    }

    /**
     * The basemap's own opacity in this view — a control of the 3D view
     * alone. The 2D side keeps its own (the Raster Basemap fold: the pane's
     * opacity, re-applied by js/visualization-modes.js), and nothing here
     * ever writes over it.
     *
     * A raster basemap is faded by a white veil laid over it, with opacity
     * (1 − this view's value): every layer's own paint stays what the 2D side
     * left there, and 0 % shows the white underbase with the LiDAR relief on
     * it. The OpenStreetMap basemap is a vector style: it fades through its
     * own paint properties instead (libertyOpacity), so its labels fade with
     * it, and the veil stays clear.
     */
    function applyBasemapAlpha() {
        if (!map || !map.getLayer(BASEMAP_VEIL_LAYER)) return;
        var alpha = Number(state.basemapAlpha);
        if (!isFinite(alpha)) alpha = 1;
        alpha = Math.max(0, Math.min(1, alpha));
        var veil = liberty3d.on ? 0 : 1 - alpha;
        try {
            if (map.getPaintProperty(BASEMAP_VEIL_LAYER, 'background-opacity') !== veil) {
                map.setPaintProperty(BASEMAP_VEIL_LAYER, 'background-opacity', veil);
            }
        } catch (e) { /* the style is reloading: the next pass writes it again */ }
    }

    function setBasemapOpacity(value) {
        var v = Number(value);
        if (!isFinite(v)) return state.basemapAlpha;
        state.basemapAlpha = Math.max(0, Math.min(1, v));
        applyBasemapAlpha();
        /* The OpenStreetMap basemap is a vector style: its layers fade through
         * their own paint properties. */
        applyLibertyOpacity(libertyOpacity());
        return state.basemapAlpha;
    }

    function setLidarOpacity(value) {
        var v = Number(value);
        if (!isFinite(v)) return state.lidarAlpha;
        state.lidarAlpha = Math.max(0, Math.min(1, v));
        applyLidarPaint();
        return state.lidarAlpha;
    }

    /* Kept on the public API for compatibility, but the globe is gone:
     * whatever is asked for, the view stays on the flat Mercator
     * projection (terrain-viewer's 3D mode). */
    function setGlobe() {
        applyProjection();
        refreshBarCopy();
        return false;
    }

    function ensureBaseFallback() {
        if (!map) return;
        /* The 2D basemap stack is the base of the 3D view: whatever the
         * mirror found in pane_satellite is drawn, and "None" means none — no
         * registry imagery may sneak in under a choice the user made. Only a
         * page with no basemap stack of its own gets the registry fallback. */
        if (mirroredBaseItem() || basemapKey() !== null) {
            /* The boot fallback is not tracked in state.rendered. Remove it
             * explicitly once the real basemap is ready. */
            if (state.status['base.imagery'] && state.status['base.imagery'].fallbackBase) {
                if (map.getLayer('base.imagery')) map.removeLayer('base.imagery');
                if (map.getSource('base.imagery')) map.removeSource('base.imagery');
                delete state.status['base.imagery'];
            }
            return;
        }
        /* No 2D basemap visible (or the 2D map is not up yet): fall back to the
         * registry's own base imagery so the 3D view is never empty. */
        var def = REGISTRY.get('base.imagery');
        if (!def || map.getSource(def.id)) return;
        try {
            map.addSource(def.id, REGISTRY.rasterSource(def, { proxyHosts: Object.keys(state.proxyHosts) }));
            map.addLayer({
                id: def.id,
                type: 'raster',
                source: def.id,
                paint: { 'raster-opacity': 1, 'raster-fade-duration': (REGISTRY.config().perf || {}).fadeDuration }
            });
            state.status[def.id] = { state: 'on', mode: 'direct', fallbackBase: true };
        } catch (e) { /* ignore */ }
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  PLAN — everything that must be on the 3D map right now
     * ═══════════════════════════════════════════════════════════════════════ */
    function activeRegistryFallbacks() {
        /* A definition is rendered from the registry ONLY when the mirror could
         * not carry it: the live 2D layer is not on the map, or its own
         * getTileUrl() produced nothing (a module that needs a tile bbox the
         * browser cannot compute). Everything the mirror did translate — which
         * is what the user sees in 2D — is drawn from the live layer instead,
         * so a layer can never appear twice or in two different places. */
        var claimed = {};
        var mirrored = [];
        state.mirror.items.forEach(function (item) {
            if (item.defId) claimed[item.defId] = true;
            if (item.layer) mirrored.push(item.layer);
        });
        /* The mirror cannot always name the definition (a canvas layer has no
         * URL to match on), but the 2D variable it lives in is just as exact. */
        function covered(def) {
            var live = def.ui && def.ui.var2d ? root[def.ui.var2d] : null;
            if (!live) return false;
            for (var i = 0; i < mirrored.length; i += 1) {
                var layer = mirrored[i];
                if (layer === live) return true;
                try {
                    if (live.hasLayer && live.hasLayer(layer)) return true;
                    if (layer._group && layer._group === live) return true;
                } catch (e) { /* ignore */ }
            }
            return false;
        }
        var out = [];
        REGISTRY.ordered().forEach(function (def) {
            if (def.stub) return;                                  /* already in the deck */
            if (def.runtimeOverlays) return;
            /* A basemap the 2D stack owns: its live layer is mirrored, or the
             * user chose to have none. */
            if (def.base && basemapKey() !== null) return;
            if (claimed[def.id]) return;
            if (covered(def)) return;                              /* the mirror has it */
            /* A LiDAR layer the focus did not choose is not drawn at all (see
             * lidarFilter): the registry fallback must respect the same rule,
             * or a layer would sneak back in through this second route. */
            if (!registryLidarAllowed(def)) return;
            var live = def.ui && def.ui.var2d ? root[def.ui.var2d] : null;
            var onMap = !!(live && leafletMap() && typeof leafletMap().hasLayer === 'function' &&
                (leafletMap().hasLayer(live) || (typeof live.getLayers === 'function' && live.getLayers().length)));
            var active = false;
            try { active = REGISTRY.is2dActive(def); } catch (e) { active = false; }
            if (!active && !onMap) return;
            /* Mirrored, but its tiles could not be built (per-tile modules). */
            if (onMap && !mirrorFailed(def)) return;
            out.push(def);
        });
        return out;
    }

    /** Did the mirror see a live layer for this definition and fail on it? */
    function mirrorFailed(def) {
        var errors = MIRROR.errors ? MIRROR.errors() : {};
        var ids = Object.keys(errors);
        if (!ids.length) return false;
        var live = def.ui && def.ui.var2d ? root[def.ui.var2d] : null;
        if (!live) return false;
        var key = '2d.' + (live._leaflet_id || '');
        return !!errors[key];
    }

    /**
     * Only the LiDAR layers the user chose in the entry dialog.
     *
     * National LiDAR pyramids are the heaviest thing on this map: a single 1 m
     * hillshade covers a country, and every one of them at once (which the 2D
     * panel happily allows, since stacking is how you compare them on flat
     * imagery) is a deck MapLibre cannot finish opening. The 3D view therefore
     * draws exactly the layers the user ticked in the focus dialog — every one
     * of them either entirely (scope: 'full') or inside the disc that was
     * prefetched for it (scope: 'disc'). Anything else LiDAR is left out BY
     * DECISION — and says so in status().lidar, never silently.
     */
    function lidarItems() {
        return state.mirror.items.filter(function (item) { return !!item.lidarKey; });
    }

    function lidarFilter() {
        var items = lidarItems();
        var notes = [];
        if (state.lidarOff) {
            if (items.length) notes.push({ reason: 'off', count: items.length });
            state.lidarNotes = notes;
            return function (item) { return !item.lidarKey; };
        }
        if (state.focus) {
            var found = items.filter(focusMatches);
            notes.push(found.length
                ? { reason: 'focused', count: items.length, scope: focusScope(),
                    keptCount: found.length,
                    kept: found.map(function (item) { return item.lidarLabel || item.lidarKey; }).join(', ') }
                : { reason: 'missing', count: items.length,
                    kept: state.focus.label || (focusLayers()[0] && focusLayers()[0].label) || state.focus.key });
            state.lidarNotes = notes;
            return function (item) {
                if (!item.lidarKey) return true;
                return !!focusMatches(item);
            };
        }
        /* No focus, but LiDAR is on the 2D map: 3D is being asked for a LiDAR
         * layer it has no prepared disc for (a LiDAR layer switched on while 3D
         * was already open, or 3D opened from the console). Draping it here is
         * exactly the slow, blank load this whole path exists to prevent —
         * nothing is draped, and the bar names the state and points at the
         * dialog (“Choose the area”). */
        if (items.length) notes.push({ reason: 'unprepared', count: items.length });
        state.lidarNotes = notes;
        return function (item) { return !item.lidarKey; };
    }

    /** Is this registry definition one of the LiDAR layers the 3D view may drape? */
    function registryLidarAllowed(def) {
        if (!def || def.group !== 'lidar') return true;
        var key = 'def:' + def.id;
        if (state.lidarOff) return false;
        if (state.focus) {
            return focusLayers().some(function (layer) {
                return layer.defId === def.id || layer.key === key || layer.lidarKey === key;
            });
        }
        return false;   /* without a focus none of the registry's own is kept */
    }

    function plan() {
        var cfg = REGISTRY.config();
        var lidarKeep = lidarFilter();
        /* The basemap is a 2D layer like any other (pane_satellite, z 398):
         * the mirror carries it, so 3D shows the very sheet the 2D map shows —
         * a dated Wayback release, a Google Earth capture, a Bing quadkey —
         * instead of a registry copy that would drift from it. */
        var items = state.mirror.items.slice().filter(lidarKeep);
        var entries = [];
        var seq = 0;

        /* 1. something must be at the bottom */
        items.forEach(function (item) {
            entries.push({ id: 'm3d-2d-' + item.key, z: item.z, seq: seq += 1, kind: item.kind, item: item, mirrored: true });
        });

        /* 2. registry fallbacks (raster only) */
        activeRegistryFallbacks().forEach(function (def) {
            entries.push({ id: def.id, z: def.z == null ? 500 : def.z, seq: seq += 1, kind: 'registry', def: def });
        });

        return {
            entries: entries,
            unsupported: state.mirror.unsupported,
            cfg: cfg
        };
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  RENDERERS — one per descriptor kind
     * ═══════════════════════════════════════════════════════════════════════ */
    function fadeDuration() { return (REGISTRY.config().perf || {}).fadeDuration || 120; }
    /* Mirrored tiles never fade in (Iconem's terrain-viewer draws every raster
     * layer over a protocol source with "raster-fade-duration": 0 and
     * "raster-resampling": "linear"). A derived tile arrives late by nature —
     * it is drawn, not downloaded — and a fade spends the next frames blending
     * in a tile the camera may already have left; drawn at once, and filtered
     * rather than blocky while it is overzoomed, a zoom reads as one motion. */
    var MIRRORED_RASTER_PAINT = { 'raster-fade-duration': 0, 'raster-resampling': 'linear' };

    /* ═══════════════════════════════════════════════════════════════════════
     *  THE HISTORICAL-MAP OFFSET (js/hist-shift.js) — the same spot in 3D
     * -----------------------------------------------------------------------
     *  In 2D the user drags a historical sheet off its true position and the
     *  offset is a CSS transform on the layer's Leaflet pane. MapLibre has no
     *  such transform, so the correction is carried as data:
     *
     *    • a raster gets its offset in the tile template
     *      (`dl2d://…/{z}/{x}/{y}?hs=<x>,<y>`) and every requested tile is
     *      composed from the neighbours the shifted window covers — the pixels
     *      the user aligned, a few pixels to the side, on the terrain;
     *    • an image overlay gets its four corners moved by the same metres.
     *
     *  One rule, both views: the offset lives on the PANE (js/hist-shift.js
     *  keys it that way), so every historical layer of a pane moves together
     *  here exactly as it does there. Nothing is hard-coded and a sheet with no
     *  offset takes the old, single-request path.
     * ═══════════════════════════════════════════════════════════════════════ */

    /** The 2D offset that applies to a mirrored item (0,0 when there is none). */
    function shiftOfItem(item) {
        if (!item || !item.pane || typeof MIRROR.shiftForPane !== 'function') return { x: 0, y: 0 };
        return MIRROR.shiftForPane(item.pane);
    }

    /** Is this an offset worth acting on? (A cached older mirror has no
     *  hasShift — the comparison still has to work, so it is spelled out.) */
    function hasShiftOf(shift) {
        if (typeof MIRROR.hasShift === 'function') return MIRROR.hasShift(shift);
        return !!(shift && (Math.abs(Number(shift.x) || 0) > 1e-3 || Math.abs(Number(shift.y) || 0) > 1e-3));
    }

    /** The transparent tile a protocol may hand back (an older mirror may not
     *  expose the disc's own helper). */
    function blankTileBytes() {
        try {
            if (MIRROR.disc && typeof MIRROR.disc.blankTile === 'function') return MIRROR.disc.blankTile();
        } catch (e) { /* fall through */ }
        return new ArrayBuffer(0);
    }

    function tileSizeOf(layer, fallback) {
        var size = Number(fallback) || 256;
        try { if (layer && layer.getTileSize) size = Number(layer.getTileSize().x) || size; } catch (e) { /* keep */ }
        return size;
    }

    /** One upstream tile's pixels, through the same CORS/proxy/blend path. */
    function tilePixelsFor(layer, z, x, y, abortController) {
        var url = MIRROR.tileUrlFor(layer, z, x, y);
        if (url) {
            var isWms = !!((layer.options && (layer.options.layers || layer.options.layer)) ||
                /[?&](service=wms|request=getmap)/i.test(url));
            return fetchTile(url, abortController, { preferProxy: isWms }).then(function (tile) {
                if (!tile || tile.blank) return null;
                return blendedTile(layer, url, tile.data);
            });
        }
        /* No URL: the 2D layer draws its own tiles — ask it for these pixels. */
        if (typeof MIRROR.renderTile === 'function') return MIRROR.renderTile(layer, z, x, y);
        return Promise.resolve(null);
    }

    /**
     * One shifted tile: the neighbour block the offset covers, drawn into a
     * single canvas at the positions the mirror worked out.
     */
    function shiftedTile(layer, templateUrl, tile, shift, abortController) {
        var hit = state.shiftCache[templateUrl];
        if (hit) return Promise.resolve(hit.slice(0));
        var size = tileSizeOf(layer);
        var px = MIRROR.shiftPixels(shift, tile.z, size);
        var plan = MIRROR.shiftMosaic(px, tile.z, tile.x, tile.y, size);
        var parts = plan.tiles.map(function (part) {
            return tilePixelsFor(layer, part.z, part.x, part.y, abortController).then(function (bytes) {
                if (!bytes) return null;
                return { data: bytes, dx: part.dx, dy: part.dy, size: part.size, srcSize: size };
            }, function () { return null; });
        });
        return Promise.all(parts).then(function (list) {
            var usable = list.filter(Boolean);
            if (!usable.length) return blankTileBytes();
            return MIRROR.composeShiftedTile(usable, size).then(function (bytes) {
                state.shiftedTiles += 1;
                var keys = Object.keys(state.shiftCache);
                if (keys.length >= BLEND_CACHE_MAX) delete state.shiftCache[keys[0]];
                state.shiftCache[templateUrl] = bytes;
                return bytes;
            });
        });
    }

    function removeRendered(id) {
        var entry = state.rendered[id];
        if (!entry) return;
        if (entry.layerIds) {
            entry.layerIds.slice().reverse().forEach(function (layerId) {
                try { if (map.getLayer(layerId)) map.removeLayer(layerId); } catch (e) { /* ignore */ }
            });
        }
        if (entry.sourceIds) {
            entry.sourceIds.forEach(function (sourceId) {
                delete state.sourceData[sourceId];
                delete state.sourceTiles[sourceId];
                try { if (map.getSource(sourceId)) map.removeSource(sourceId); } catch (e) { /* ignore */ }
            });
        }
        delete state.rendered[id];
        delete state.bound[id];
        delete state.status[id];
    }

    /* MapLibre re-parses whatever setData() is handed, and sync() runs on every
     * pan, panel change and 1.5 s poll. The mirror hands out the *identical*
     * GeoJSON object while a layer has not changed (its group cache), so
     * re-uploading it would reparse a 20 000-feature Roman-roads bundle on every
     * moveend — the “3D crawls while the roads are on” report. */
    function setSourceData(sourceId, data) {
        if (!map) return false;                       /* 3D closed: nothing to upload to */
        var source = map.getSource(sourceId);
        if (!source) return false;
        if (state.sourceData[sourceId] === data) return true;
        try {
            source.setData(data);
            state.sourceData[sourceId] = data;
        } catch (e) { return false; }
        return true;
    }

    /* setTiles() re-loads the whole source — every visible tile is asked for
     * again, and MapLibre aborts the requests already in flight. Renderers run
     * on every pan, panel change and 1.5 s poll, so a steady-state sync must not
     * call it: the template is remembered, and only a real change (or a forced
     * reload after a host healed) reaches the map. Reloading every 1.5 s is what
     * made the LiDAR layers look like they never finish loading in 3D. */
    function setSourceTiles(sourceId, tiles, force) {
        if (!map) return false;                       /* 3D closed: nothing to reload */
        var source = map.getSource(sourceId);
        if (!source) return false;
        var key = (tiles || []).join('|');
        if (!force && state.sourceTiles[sourceId] === key) return true;
        try {
            if (typeof source.setTiles === 'function') {
                source.setTiles(tiles);
                state.sourceTiles[sourceId] = key;
                return true;
            }
        } catch (e) { /* ignore */ }
        return false;
    }

    /* A solid backing belongs to the individual LiDAR raster, not to the
     * basemap: it follows deck order, the focus and the raster's opacity. */
    var grayBackingControls = {
        'lidar.ro2m': 'lidarRo2mDisableTransparency',
        'lidar.ro5m': 'lidarRo5mDisableTransparency',
        'lidar.ro1m': 'lidarRo1mDisableTransparency'
    };
    var grayBackingWorld = {
        type: 'FeatureCollection', features: [{ type: 'Feature', properties: {},
            geometry: { type: 'MultiPolygon', coordinates: [
                [[[-180, -85.0511], [0, -85.0511], [0, 85.0511], [-180, 85.0511], [-180, -85.0511]]],
                [[[0, -85.0511], [180, -85.0511], [180, 85.0511], [0, 85.0511], [0, -85.0511]]]
            ] } }]
    };
    var grayBackingDiscKey = '';
    var grayBackingDisc = null;

    function renderGrayBacking(entry, focused, discFocus) {
        var item = entry.item;
        var controlId = grayBackingControls[item.lidarKey];
        var checkbox = controlId && document.getElementById(controlId);
        var sourceId = entry.id + '-gray-src';
        var layerId = entry.id + '-gray';
        var data = grayBackingWorld;
        var wanted = focused && checkbox && checkbox.checked;
        if (wanted && discFocus) {
            var mask = state.focus && state.focus.mask;
            var key = mask && [mask.lat, mask.lng, mask.radiusKm].join(',');
            if (key !== grayBackingDiscKey) {
                grayBackingDiscKey = key;
                grayBackingDisc = mask && MIRROR.disc && MIRROR.disc.geojson
                    ? MIRROR.disc.geojson(mask, 96) : null;
            }
            data = grayBackingDisc;
            wanted = !!data;
        }
        if (!wanted) {
            if (map.getLayer(layerId)) map.removeLayer(layerId);
            if (map.getSource(sourceId)) map.removeSource(sourceId);
            delete state.sourceData[sourceId];
            return null;
        }
        if (!map.getSource(sourceId)) {
            map.addSource(sourceId, { type: 'geojson', data: data });
            state.sourceData[sourceId] = data;
        } else {
            setSourceData(sourceId, data);
        }
        var opacity = item.opacity == null ? 1 : Math.max(0, Math.min(1, Number(item.opacity)));
        if (!isFinite(opacity)) opacity = 1;
        if (!map.getLayer(layerId)) {
            map.addLayer({ id: layerId, type: 'fill', source: sourceId,
                paint: { 'fill-color': '#808080', 'fill-opacity': opacity } });
        } else {
            map.setPaintProperty(layerId, 'fill-opacity', opacity);
        }
        return { sourceId: sourceId, layerId: layerId };
    }

    function renderRaster(entry) {
        var item = entry.item;
        var sourceId = entry.id + '-src';
        /* One focused layer has ONE route (see rasterTilesFor). The flag has to
         * be known before the template is chosen: a def-backed LiDAR layer must
         * not fall back to the registry's own renderer, because that renderer
         * is a different tile source with a different CORS/proxy policy and no
         * knowledge of the disc the user prepared. */
        var focused = !!(state.focus && focusMatches(item));
        /* Only a DISC focus bounds the source and caps its zoom. A whole-layer
         * focus draws the layer the way the 2D map does: everywhere, at every
         * zoom the layer has. */
        var discFocus = focused && focusScope(state.focus) === 'disc';
        var plan = discFocus ? planForLayer(item.lidarKey || item.key) : null;
        var tiles = rasterTilesFor(item, focused);
        var photoInfo = focused && photoInfoFor(item.layer, item.key);
        var spec = {
            type: 'raster',
            tiles: tiles,
            tileSize: item.tileSize || 256,
            minzoom: item.minzoom == null ? 0 : item.minzoom,
            maxzoom: item.maxzoom == null ? 22 : item.maxzoom,
            attribution: item.attribution || '',
            fadeDuration: 0
        };
        if (item.bounds) spec.bounds = item.bounds;
        /* The focused LiDAR layer is limited to the disc the user prepared: a
         * raster source with `bounds` never asks for a tile outside it, which is
         * the difference between a few hundred prepared tiles and a national
         * pyramid nobody asked for. The tiles that only graze the disc's
         * rectangle are clipped pixel by pixel in the protocol handler. */
        if (discFocus && state.focus.bounds) spec.bounds = state.focus.bounds;
        /* …and it stops at the deepest zoom the prefetch actually prepared
         * for THIS layer (a disc can hold several layers, each with its own
         * native maximum and its own plan). Without this the source kept the
         * layer's native maximum, so pinching past the prepared ceiling made
         * MapLibre request tiles that were never downloaded: each one went
         * through dl2d:// into a live fetch that raced MapLibre's
         * cancel-while-zooming, and a phone spent the pinch showing the base
         * map. Capped here, the same pinch OVERZOOMS the prepared tiles
         * (sharp down to ~0.5 m/px at z18): LiDAR stays on screen, no request
         * is made, and the only thing lost is detail the prefetch never
         * bought. A whole-layer focus has no plan at all, so nothing is
         * capped: the layer loads entirely, exactly as asked. */
        if (discFocus && plan && plan.zoomTo != null) {
            /* Never below the source's own floor: a maxzoom under minzoom is a
             * source MapLibre can only draw nothing for, which is one more way
             * a "prepared" disc ends up as the base map alone. */
            spec.maxzoom = Math.max(Number(spec.minzoom) || 0,
                Math.min(Number(spec.maxzoom), Number(plan.zoomTo)));
        }
        if (photoInfo) spec.maxzoom = Math.min(spec.maxzoom, photoInfo.zoom);
        var rasterOpacity = photoInfo ? 1 : (item.opacity == null ? 1 : item.opacity);
        if (!map.getSource(sourceId)) {
            map.addSource(sourceId, spec);
        } else {
            try {
                var current = map.getSource(sourceId).tiles || [];
                if (current[0] !== spec.tiles[0]) setSourceTiles(sourceId, spec.tiles, true);
                if (typeof map.getSource(sourceId).setMaxZoom === 'function') { /* MapLibre updates via source reload */ }
            } catch (e) { /* ignore */ }
        }
        var layerId = entry.id;
        if (!map.getLayer(layerId)) {
            map.addLayer({
                id: layerId,
                type: 'raster',
                source: sourceId,
                paint: Object.assign({ 'raster-opacity': rasterOpacity }, MIRRORED_RASTER_PAINT)
            });
        } else {
            map.setPaintProperty(layerId, 'raster-opacity', rasterOpacity);
        }
        var viaProtocol = /^dl2d:\/\//.test(tiles[0]);
        state.status[entry.id] = {
            state: 'on',
            mode: viaProtocol ? 'live 2D layer' : (shouldProxy(hostOfUrl(tiles[0])) ? 'proxy' : 'direct'),
            /* The 2D look of these layers comes from a CSS blend mode MapLibre
             * lacks; the tiles are repainted instead (see blendedTile). */
            blend: item.blend || null,
            kind: item.kind,
            mirrored: true,
            defId: item.defId || null,
            label: item.label,
            paneZ: item.z,
            pane: item.pane || null,
            /* Non-null when this layer is drawn where the user aligned it in
             * 2D, not where its service puts it. */
            shift: (function () {
                var o = shiftOfItem(item);
                return hasShiftOf(o) ? { x: o.x, y: o.y } : null;
            })(),
            /* One LiDAR layer at a time, inside one prepared disc. */
            lidarKey: item.lidarKey || null,
            focused: focused
        };
        var backing = renderGrayBacking(entry, focused, discFocus);
        return {
            sourceIds: backing ? [sourceId, backing.sourceId] : [sourceId],
            layerIds: backing ? [backing.layerId, layerId] : [layerId]
        };
    }

    /**
     * The tile template of a mirrored raster layer.
     *
     * A layer that is bound to a registry definition uses the definition's own
     * template (direct, or the tested `?layer=…` proxy route, which re-projects
     * the tile bbox for services that cannot answer Web Mercator). Anything
     * else — a plugin layer, a runtime layer, a service the registry does not
     * know — is asked tile by tile from the live Leaflet layer through the
     * `dl2d://` protocol: the layer's own getTileUrl() builds the request, so
     * its LAYERS / FORMAT / VERSION / STYLE / TIME parameters cannot drift from
     * what the 2D map asks for.
     *
     * THE FOCUSED LiDAR LAYER IS THE EXCEPTION, AND ALWAYS TAKES THE dl2d://
     * ROUTE — def-backed or not. js/lidar-3d-focus.js prepares the disc through
     * that very route: the live layer's own URL, the viewer's own CORS/proxy
     * decision (`preferProxy` for the WMS products, the healed-host rule for
     * the rest) and the disc clip. A registry template is a *different* renderer
     * with a different policy — `dl3d://` for the bbox builders, `?layer=…` the
     * moment the prefetch healed the host, or the provider URL for the tile
     * builders — and none of them asks the prepared cache for anything. So a
     * disc the dialog had just reported as ready was rebuilt tile by tile from
     * the network, and on a host that only answers through the proxy the whole
     * sheet came back empty over the base map: “the fetch finishes, the tiles
     * are ready, and 3D shows only the base map”. One focused layer, one route.
     */
    function rasterTilesFor(item, focused) {
        /* A historical map the user moved in 2D takes the live-2D-layer route
         * whatever its definition says: the offset travels in the dl2d://
         * template (`?hs=…`) and the handler composes the shifted tile. A
         * registry template is a different renderer with no knowledge of the
         * offset, so using it here would put the sheet back on its true
         * position — the whole point of the correction is that it is NOT
         * there. Layers with no per-tile route (`render: 'none'`) keep the
         * registry template: a sheet in the wrong place beats no sheet. */
        var itemShift = shiftOfItem(item);
        if (hasShiftOf(itemShift) && item.template && item.render !== 'none' && item.layer) {
            return [MIRROR.shiftTemplate(item.template, itemShift)];
        }
        /* `render: 'none'` is the one mirrored raster with no per-tile route at
         * all (no getTileUrl, no createTile): the dl2d handler could not build
         * a single one of its tiles, so it keeps the registry's template. A
         * focused item whose live layer is gone (the descriptor outlived it)
         * keeps it too — a registry template that still works beats a key the
         * dl2d handler can only reject. */
        if ((!focused || item.render === 'none' || !item.layer) && item.defId) {
            var def = REGISTRY.get(item.defId);
            if (def) {
                var spec = REGISTRY.rasterSource(def, {
                    proxyHosts: Object.keys(state.proxyHosts),
                    time: REGISTRY.timeOf(def),
                    mode: REGISTRY.modeOf(def, {})
                });
                if (spec.tiles && spec.tiles.length) return spec.tiles;
                if (spec.tiles && spec.tiles.length === 0) {
                    /* Nothing to build (module not loaded): fall through to the
                     * live 2D layer, which builds it in the browser. */
                }
            }
        }
        return [item.template];
    }

    var REFRESH_RADIUS_KM = 1;

    function refreshRegistrySpec(def) {
        if (!def || typeof REGISTRY.rasterSource !== 'function') return null;
        try {
            return REGISTRY.rasterSource(def, {
                proxyHosts: Object.keys(state.proxyHosts),
                time: REGISTRY.timeOf(def),
                mode: REGISTRY.modeOf(def, {})
            });
        } catch (e) { return null; }
    }

    function refreshDefLabel(def) {
        var title = def && def.title;
        if (title && typeof title === 'object') title = title[lang()] || title.en || title.ro;
        return String(title || (def && def.id) || 'raster layer');
    }

    /** Fail closed on every LiDAR spelling the live map / registry can carry. */
    function isRefreshLidar(item, def) {
        if (item && item.lidarKey) return true;
        if (def && def.group === 'lidar') return true;
        var layer = item && item.layer;
        if (!layer) return false;
        if (layer._dlLidar && layer._dlLidar.key) return true;
        try {
            if (root._lidarGroup && typeof root._lidarGroup.hasLayer === 'function' &&
                    root._lidarGroup.hasLayer(layer)) return true;
        } catch (e) { /* ignore */ }
        var options = layer.options || {};
        return /\blidar\b/i.test(String(options.name || '') + ' ' + String(options.className || ''));
    }

    function refreshTileInBounds(bounds, z, x, y) {
        if (!bounds || bounds.length < 4 || !MIRROR.disc || !MIRROR.disc.tileBounds) return true;
        var tile = MIRROR.disc.tileBounds(z, x, y);
        var south = Number(bounds[1]), north = Number(bounds[3]);
        if (tile.north < south || tile.south > north) return false;
        var west = Number(bounds[0]), east = Number(bounds[2]);
        if (west <= east) return tile.east >= west && tile.west <= east;
        /* A bounds box crossing the antimeridian is two longitude ranges. */
        return tile.east >= west || tile.west <= east;
    }

    function refreshTileBbox3857(z, x, y) {
        var half = Math.PI * 6378137;
        var size = (2 * half) / Math.pow(2, z);
        var minX = -half + x * size;
        var maxY = half - y * size;
        return [minX, maxY - size, minX + size, maxY].join(',');
    }

    /** Resolve the standard MapLibre placeholders for one Web-Mercator tile. */
    function refreshUrlFromTemplate(template, tile, scheme, def) {
        var url = String(template || '');
        if (!url) return '';
        if (/^dl3d:\/\//.test(url)) {
            try { return def && REGISTRY.tileUrlAt ? REGISTRY.tileUrlAt(def, tile.z, tile.x, tile.y) : ''; }
            catch (e) { return ''; }
        }
        var n = Math.pow(2, tile.z);
        var tmsY = n - 1 - tile.y;
        var y = scheme === 'tms' ? tmsY : tile.y;
        return url
            .replace(/\{bbox-epsg-3857\}/gi, refreshTileBbox3857(tile.z, tile.x, tile.y))
            .replace(/\{bbox-epsg-900913\}/gi, refreshTileBbox3857(tile.z, tile.x, tile.y))
            .replace(/\{-y\}/g, String(tmsY))
            .replace(/\{z\}/g, String(tile.z))
            .replace(/\{x\}/g, String(tile.x))
            .replace(/\{y\}/g, String(y));
    }

    function refreshSourceIds(entry) {
        var rendered = entry && state.rendered[entry.id];
        if (rendered && rendered.sourceIds && rendered.sourceIds.length) return rendered.sourceIds.slice();
        if (!entry) return [];
        if (entry.kind === 'registry') return [entry.id];
        if (entry.kind === 'raster') return [entry.id + '-src'];
        return [];
    }

    function makeRegistryRefreshSource(def, entry, item) {
        if (!def || isRefreshLidar(item, def)) return null;
        var spec = refreshRegistrySpec(def);
        if (!spec || !spec.tiles || !spec.tiles.length) return null;
        var template = String(spec.tiles[0] || '');
        var key = item ? item.key : 'def:' + def.id;
        var sourceIds = refreshSourceIds(entry);
        return {
            key: key,
            label: (item && item.label) || refreshDefLabel(def),
            defId: def.id,
            layerKey: key,
            template: template,
            route: 'url',
            minZoom: item && item.minzoom != null ? item.minzoom : spec.minzoom,
            maxZoom: item && item.maxzoom != null ? item.maxzoom : spec.maxzoom,
            tileSize: (item && item.tileSize) || spec.tileSize || 256,
            bounds: (item && item.bounds) || spec.bounds || null,
            scheme: spec.scheme || null,
            paneZ: item && item.z != null ? item.z : (def.z == null ? 500 : def.z),
            sourceIds: sourceIds,
            order: entry && entry.seq || 0,
            urlFor: function (tile) { return refreshUrlFromTemplate(template, tile, spec.scheme, def); }
        };
    }

    function makeRefreshSource(entry) {
        if (!entry) return null;
        if (entry.kind === 'registry') return makeRegistryRefreshSource(entry.def, entry, null);
        if (entry.kind !== 'raster' || !entry.item) return null;
        var item = entry.item;
        var def = item.defId ? REGISTRY.get(item.defId) : null;
        if (isRefreshLidar(item, def)) return null;
        /* A def-backed mirrored layer uses the exact registry template the 3D
         * source uses (including a proxy or a per-tile dl3d:// builder). */
        if (def) {
            var registrySource = makeRegistryRefreshSource(def, entry, item);
            if (registrySource) return registrySource;
        }
        var layer = item.layer;
        if (!layer || item.render === 'none') return null;
        if (item.render === 'canvas') {
            return {
                key: item.key,
                label: item.label || item.key,
                layerKey: item.key,
                template: MIRROR.templateFor ? MIRROR.templateFor(layer) : item.template,
                route: 'canvas',
                minZoom: item.minzoom,
                maxZoom: item.maxzoom,
                tileSize: item.tileSize || 256,
                bounds: item.bounds || null,
                paneZ: item.z,
                sourceIds: refreshSourceIds(entry),
                order: entry.seq || 0
            };
        }
        if (typeof MIRROR.tileUrlFor !== 'function') return null;
        return {
            key: item.key,
            label: item.label || item.key,
            layerKey: item.key,
            template: MIRROR.templateFor ? MIRROR.templateFor(layer) : item.template,
            route: 'url',
            minZoom: item.minzoom,
            maxZoom: item.maxzoom,
            tileSize: item.tileSize || 256,
            bounds: item.bounds || null,
            paneZ: item.z,
            sourceIds: refreshSourceIds(entry),
            order: entry.seq || 0,
            preferProxy: function (url) {
                var options = layer.options || {};
                return !!((options.layers || options.layer) || /[?&](service=wms|request=getmap)/i.test(url || ''));
            },
            urlFor: function (tile) {
                try { return MIRROR.tileUrlFor(layer, tile.z, tile.x, tile.y) || ''; }
                catch (e) { return ''; }
            }
        };
    }

    function makeTemplateRefreshSource(options) {
        options = options || {};
        var templates = options.tiles || [];
        if (!templates.length) return null;
        var template = String(templates[0] || '');
        if (!template) return null;
        return {
            key: options.key,
            label: options.label || options.key || 'raster source',
            layerKey: options.key,
            template: template,
            route: 'url',
            minZoom: options.minZoom,
            maxZoom: options.maxZoom,
            tileSize: options.tileSize || 256,
            bounds: options.bounds || null,
            scheme: options.scheme || null,
            paneZ: options.paneZ == null ? -1 : options.paneZ,
            sourceIds: options.sourceIds || [],
            order: options.order || 0,
            urlFor: function (tile) { return refreshUrlFromTemplate(template, tile, options.scheme, null); }
        };
    }

    function tileDistanceFromCentre(disc, z, x, y) {
        if (!MIRROR.disc || !MIRROR.disc.distanceM || !MIRROR.disc.latAt || !MIRROR.disc.lngAt) return 0;
        return MIRROR.disc.distanceM(disc, {
            lat: MIRROR.disc.latAt(y + 0.5, z),
            lng: MIRROR.disc.lngAt(x + 0.5, z)
        });
    }

    /**
     * Make a lazy plan for every active non-LiDAR raster source. It records an
     * exact tile count up front, then emits one zoom level at a time so an
     * unusually deep source does not require a huge tile-list allocation.
     */
    function planTileRefresh(center) {
        center = center || (map && map.getCenter ? map.getCenter() : null);
        var lat = center && Number(center.lat);
        var rawLng = center && Number(center.lng);
        /* MapLibre can report an unwrapped longitude after panning through a
         * world copy. Tile x is canonical, so normalize before making the disc
         * or a centre east/west of ±180° would produce an empty tile window. */
        var lng = isFinite(rawLng) ? ((rawLng + 180) % 360 + 360) % 360 - 180 : NaN;
        var disc = isFinite(lat) && isFinite(lng)
            ? MIRROR.disc.of({ lat: lat, lng: lng, radiusKm: REFRESH_RADIUS_KM }) : null;
        if (!disc) return { center: null, radiusKm: REFRESH_RADIUS_KM, total: 0, layers: [], groups: [], skipped: [], sourceIds: [], nextEntry: function () { return null; } };

        collectMirror();
        var active = plan();
        var sources = [];
        var skipped = [];
        var seen = {};
        active.entries.forEach(function (entry) {
            if (entry.kind !== 'raster' && entry.kind !== 'registry') return;
            var source = makeRefreshSource(entry);
            if (!source) {
                var def = entry.def || (entry.item && entry.item.defId ? REGISTRY.get(entry.item.defId) : null);
                if (!isRefreshLidar(entry.item, def)) skipped.push((entry.item && entry.item.label) || (def && refreshDefLabel(def)) || entry.id);
                return;
            }
            if (seen[source.key]) return;
            seen[source.key] = true;
            sources.push(source);
        });

        /* The fallback base map is added outside plan() only if no live 2D
         * basemap exists. Include it when it is actually present in the deck. */
        if (!mirroredBaseItem() && map && map.getSource) {
            try {
                if (map.getSource('base.imagery')) {
                    var baseDef = REGISTRY.get('base.imagery');
                    var baseSource = makeRegistryRefreshSource(baseDef,
                        { id: 'base.imagery', kind: 'registry', seq: -1 }, null);
                    if (baseSource && !seen[baseSource.key]) {
                        seen[baseSource.key] = true;
                        sources.push(baseSource);
                    }
                }
            } catch (e) { /* ignore */ }
        }

        /* The 3D terrain DEM is an active raster source too. It is not LiDAR;
         * use the same mobile zoom ceiling as buildStyle(). */
        if (map && map.getSource) {
            var dem = terrainSource();
            if (dem && !dem.missingKey && dem.tiles && dem.tiles.length) {
                var demMax = isMobile()
                    ? Math.min(Number(dem.maxzoom == null ? 22 : dem.maxzoom), Number((REGISTRY.config().perf || {}).mobileMaxTerrainZoom || 22))
                    : dem.maxzoom;
                var demSource = makeTemplateRefreshSource({
                    key: 'source:' + (dem.id || 'terrain-dem'),
                    label: '3D terrain elevation',
                    tiles: dem.tiles,
                    minZoom: isMobile() ? 0 : dem.minzoom,
                    maxZoom: demMax,
                    tileSize: dem.tileSize || 256,
                    sourceIds: [dem.id]
                });
                try {
                    if (demSource && map.getSource(dem.id)) {
                        if (!seen[demSource.key]) sources.push(demSource);
                        seen[demSource.key] = true;
                    }
                } catch (e) { /* ignore */ }
            }
        }

        var targetZoom = map && map.getZoom ? Math.round(Number(map.getZoom()) || 0) : 0;
        var groups = [];
        var total = 0;
        sources.forEach(function (source) {
            var rawMin = Number(source.minZoom);
            var rawMax = Number(source.maxZoom);
            var minZoom = Math.max(0, Math.min(22, isFinite(rawMin) ? Math.ceil(rawMin) : 0));
            var maxZoom = Math.max(0, Math.min(22, isFinite(rawMax) ? Math.floor(rawMax) : 22));
            source.zoomFrom = minZoom;
            source.zoomTo = maxZoom;
            source.tileCount = 0;
            if (maxZoom < minZoom) return;
            for (var z = minZoom; z <= maxZoom; z += 1) {
                var window = MIRROR.disc.tileWindow(disc, z);
                var count = 0;
                for (var x = window.x0; x <= window.x1; x += 1) {
                    for (var y = window.y0; y <= window.y1; y += 1) {
                        if (!MIRROR.disc.touchesTile(disc, z, x, y)) continue;
                        if (!refreshTileInBounds(source.bounds, z, x, y)) continue;
                        count += 1;
                    }
                }
                if (!count) continue;
                source.tileCount += count;
                total += count;
                groups.push({ source: source, z: z, window: window, count: count, started: false, tiles: null, tileIndex: 0 });
            }
        });

        groups.sort(function (a, b) {
            var zoomPriority = Math.abs(b.z - targetZoom) - Math.abs(a.z - targetZoom);
            if (zoomPriority) return zoomPriority; /* the live camera zoom is prepared last */
            if (a.z !== b.z) return a.z - b.z;
            if (a.source.paneZ !== b.source.paneZ) return a.source.paneZ - b.source.paneZ;
            return a.source.order - b.source.order;
        });

        var groupIndex = 0;
        function loadGroupTiles(group) {
            var tiles = [];
            var window = group.window;
            for (var x = window.x0; x <= window.x1; x += 1) {
                for (var y = window.y0; y <= window.y1; y += 1) {
                    if (!MIRROR.disc.touchesTile(disc, group.z, x, y)) continue;
                    if (!refreshTileInBounds(group.source.bounds, group.z, x, y)) continue;
                    tiles.push({ z: group.z, x: x, y: y,
                        distanceM: tileDistanceFromCentre(disc, group.z, x, y) });
                }
            }
            /* primed cache is FIFO: far tiles first keeps centre/current-zoom
             * tiles resident for the first 3D repaint on memory-limited phones. */
            tiles.sort(function (a, b) { return b.distanceM - a.distanceM; });
            group.tiles = tiles;
            group.started = true;
        }

        function nextEntry() {
            while (groupIndex < groups.length) {
                var group = groups[groupIndex];
                if (!group.started) loadGroupTiles(group);
                if (group.tileIndex >= group.tiles.length) {
                    group.tiles = null;
                    group.tileIndex = 0;
                    groupIndex += 1;
                    continue;
                }
                var tile = group.tiles[group.tileIndex++];
                var source = group.source;
                if (source.route === 'canvas') {
                    return { route: 'canvas', layerKey: source.layerKey, template: source.template,
                        z: tile.z, x: tile.x, y: tile.y };
                }
                var url = '';
                try { url = source.urlFor ? source.urlFor(tile) : ''; } catch (e) { url = ''; }
                if (!url) {
                    return { error: 'could not build a tile URL for ' + source.label + ' at ' +
                        tile.z + '/' + tile.x + '/' + tile.y, layerKey: source.layerKey,
                        template: source.template, z: tile.z, x: tile.x, y: tile.y };
                }
                var preferProxy = false;
                try { preferProxy = typeof source.preferProxy === 'function' && source.preferProxy(url); }
                catch (e) { preferProxy = false; }
                return { route: 'url', url: url, layerKey: source.layerKey, defId: source.defId,
                    template: source.template, preferProxy: preferProxy, z: tile.z, x: tile.x, y: tile.y };
            }
            return null;
        }

        var sourceIds = [];
        sources.forEach(function (source) {
            (source.sourceIds || []).forEach(function (id) {
                if (sourceIds.indexOf(id) === -1) sourceIds.push(id);
            });
        });
        return {
            center: { lat: lat, lng: lng },
            radiusKm: REFRESH_RADIUS_KM,
            targetZoom: targetZoom,
            total: total,
            groups: groups,
            layers: sources.map(function (source) {
                return { key: source.key, label: source.label, zoomFrom: source.zoomFrom,
                    zoomTo: source.zoomTo, count: source.tileCount };
            }),
            skipped: skipped,
            sourceIds: sourceIds,
            nextEntry: nextEntry
        };
    }

    function refreshCountText(value) {
        var count = Math.max(0, Number(value) || 0);
        try { return count.toLocaleString(lang()); } catch (e) { return String(count); }
    }

    function refreshCopy(key, values) {
        var text = t(key);
        Object.keys(values || {}).forEach(function (name) {
            text = text.replace('{' + name + '}', refreshCountText(values[name]));
        });
        return text;
    }

    function paintRefreshControl(mode, text, countText, announce) {
        if (!refreshBtn) return;
        var label = text || t('refreshTitle');
        refreshBtn.classList.remove('is-busy', 'is-stopping', 'is-result', 'is-error');
        if (mode === 'busy') refreshBtn.classList.add('is-busy');
        if (mode === 'stopping') refreshBtn.classList.add('is-stopping');
        if (mode === 'result') refreshBtn.classList.add('is-result');
        if (mode === 'error') refreshBtn.classList.add('is-error');
        refreshBtn.disabled = mode === 'stopping';
        refreshBtn.setAttribute('aria-busy', mode === 'busy' || mode === 'stopping' ? 'true' : 'false');
        refreshBtn.setAttribute('aria-label', mode === 'busy' ? t('refreshStop') : label);
        refreshBtn.title = mode === 'busy' ? t('refreshStop') + ' — ' + label : label;
        if (refreshIcon) refreshIcon.textContent = mode === 'result' ? '✓' : (mode === 'error' ? '!' : '↻');
        if (refreshCount) {
            refreshCount.textContent = countText || '';
            refreshCount.hidden = !countText;
        }
        if (refreshStatus && announce !== false) refreshStatus.textContent = label;
    }

    function resetRefreshControl() {
        if (refreshStatusTimer) root.clearTimeout(refreshStatusTimer);
        refreshStatusTimer = null;
        if (refreshJob) return;
        paintRefreshControl('idle', t('refreshTitle'), '', true);
    }

    function showRefreshResult(mode, message, countText) {
        if (refreshStatusTimer) root.clearTimeout(refreshStatusTimer);
        refreshStatusTimer = null;
        paintRefreshControl(mode || 'result', message, countText || '', true);
        refreshStatusTimer = root.setTimeout(function () {
            if (!refreshJob) resetRefreshControl();
        }, 7000);
    }

    function reloadRefreshSources(refreshPlan) {
        if (!map || !refreshPlan || !refreshPlan.sourceIds) return;
        refreshPlan.sourceIds.forEach(function (sourceId) {
            var source = null;
            try { source = map.getSource(sourceId); } catch (e) { source = null; }
            if (!source || !source.tiles || !source.tiles.length) return;
            setSourceTiles(sourceId, source.tiles.slice(), true);
        });
    }

    function emptyRefreshReport(message) {
        return { total: 0, done: 0, prepared: 0, failed: 0, stopped: false,
            bytes: 0, errors: message ? [message] : [], skipped: [] };
    }

    /** Refresh every active raster source around the 3D camera centre. */
    function refreshTiles() {
        if (refreshJob) {
            if (!refreshJob.stop) {
                refreshJob.stop = true;
                var latest = refreshJob.report || { done: 0, total: refreshJob.plan.total };
                paintRefreshControl('stopping', refreshCopy('refreshStopping', latest),
                    refreshCountText(latest.done) + '/' + refreshCountText(latest.total), true);
            }
            return refreshJob.promise || Promise.resolve(refreshJob.report || emptyRefreshReport());
        }
        if (!state.open || !map) {
            var closedReport = emptyRefreshReport(t('refreshUnavailable'));
            showRefreshResult('error', t('refreshUnavailable'));
            return Promise.resolve(closedReport);
        }
        if (state.prefetching) {
            var busyReport = emptyRefreshReport(t('refreshBusy'));
            showRefreshResult('result', t('refreshBusy'));
            return Promise.resolve(busyReport);
        }
        var camera = null;
        try { camera = map.getCenter(); } catch (e) { camera = null; }
        var refreshPlan = null;
        try { refreshPlan = planTileRefresh(camera); }
        catch (planningError) {
            var planningReport = emptyRefreshReport(String((planningError && planningError.message) || planningError));
            showRefreshResult('error', String((planningError && planningError.message) || planningError));
            return Promise.resolve(planningReport);
        }
        if (!refreshPlan.center) {
            var centerReport = emptyRefreshReport(t('refreshUnavailable'));
            showRefreshResult('error', t('refreshUnavailable'));
            return Promise.resolve(centerReport);
        }
        if (!refreshPlan.total) {
            var noTiles = emptyRefreshReport(t('refreshNoLayers'));
            noTiles.center = refreshPlan.center;
            noTiles.radiusKm = refreshPlan.radiusKm;
            noTiles.layers = refreshPlan.layers;
            noTiles.skipped = refreshPlan.skipped;
            var noTilesMessage = t('refreshNoLayers');
            if (refreshPlan.skipped.length) noTilesMessage += ' (' + refreshCountText(refreshPlan.skipped.length) + ')';
            showRefreshResult('result', noTilesMessage);
            return Promise.resolve(noTiles);
        }

        var job = { stop: false, plan: refreshPlan, report: null, lastPaintAt: 0,
            lastAnnouncedPercent: -1, promise: null };
        refreshJob = job;
        if (refreshStatusTimer) root.clearTimeout(refreshStatusTimer);
        refreshStatusTimer = null;
        var initial = { done: 0, total: refreshPlan.total };
        paintRefreshControl('busy', refreshCopy('refreshProgress', initial),
            '0/' + refreshCountText(refreshPlan.total), true);

        var prefetch;
        try {
            prefetch = prefetchTiles(null, {
                total: refreshPlan.total,
                nextEntry: refreshPlan.nextEntry,
                shouldStop: function () { return job.stop; },
                onProgress: function (report) {
                    job.report = report;
                    var now = Date.now();
                    if (report.done === report.total || now - job.lastPaintAt >= 300) {
                        job.lastPaintAt = now;
                        var copy = refreshCopy(job.stop ? 'refreshStopping' : 'refreshProgress', report);
                        var percent = report.total ? Math.floor((report.done / report.total) * 100) : 100;
                        var announce = report.done === report.total || percent >= job.lastAnnouncedPercent + 5;
                        if (announce) job.lastAnnouncedPercent = percent;
                        paintRefreshControl(job.stop ? 'stopping' : 'busy', copy,
                            refreshCountText(report.done) + '/' + refreshCountText(report.total), announce);
                    }
                }
            });
        } catch (error) { prefetch = Promise.reject(error); }

        job.promise = Promise.resolve(prefetch).then(function (report) {
            report.center = refreshPlan.center;
            report.radiusKm = refreshPlan.radiusKm;
            report.layers = refreshPlan.layers;
            report.layerCount = refreshPlan.layers.filter(function (layer) { return layer.count > 0; }).length;
            report.skipped = refreshPlan.skipped.slice();
            reloadRefreshSources(refreshPlan);
            if (refreshJob === job) refreshJob = null;
            var message = report.stopped
                ? refreshCopy('refreshStopped', report)
                : refreshCopy('refreshDone', report);
            if (report.skipped.length) message += ' · skipped ' + refreshCountText(report.skipped.length);
            showRefreshResult(report.failed ? 'error' : 'result', message,
                refreshCountText(report.prepared) + '/' + refreshCountText(report.total));
            return report;
        }, function (error) {
            var report = emptyRefreshReport(String((error && error.message) || error));
            report.center = refreshPlan.center;
            report.radiusKm = refreshPlan.radiusKm;
            report.layers = refreshPlan.layers;
            report.skipped = refreshPlan.skipped.slice();
            if (refreshJob === job) refreshJob = null;
            showRefreshResult('error', String((error && error.message) || error));
            return report;
        });
        return job.promise;
    }

    function renderRegistryRaster(entry) {
        var def = entry.def;
        var spec = REGISTRY.rasterSource(def, {
            proxyHosts: Object.keys(state.proxyHosts),
            time: REGISTRY.timeOf(def),
            mode: def.modes || (def.kind === 'dynamic' && typeof def.resolve === 'function') ? REGISTRY.modeOf(def, {}) : ''
        });
        var focused = !!(state.focus && focusMatches({ defId: def.id, lidarKey: 'def:' + def.id }));
        var discFocus = focused && focusScope(state.focus) === 'disc';
        var plan = discFocus ? planForLayer('def:' + def.id) : null;
        if (discFocus && state.focus.bounds) spec.bounds = state.focus.bounds;
        /* Same ceiling as the mirrored path: prepared up to plan.zoomTo, then
         * overzoomed — never a zoom the prefetch did not buy. A whole-layer
         * focus has no plan, so the registry's own zoom window stands. */
        if (discFocus && plan && plan.zoomTo != null) {
            /* Floored at the source's own minzoom — see renderRaster(). */
            spec.maxzoom = Math.max(Number(spec.minzoom) || 0,
                Math.min(Number(spec.maxzoom == null ? 22 : spec.maxzoom), Number(plan.zoomTo)));
        }
        if (!spec.tiles || !spec.tiles.length) {
            state.status[entry.id] = { state: 'unsupported', reason: 'no tile template (module not loaded?)' };
            return null;
        }
        if (!map.getSource(entry.id)) {
            map.addSource(entry.id, spec);
        } else {
            try { setSourceTiles(entry.id, spec.tiles); } catch (e) { /* ignore */ }
        }
        if (!map.getLayer(entry.id)) {
            map.addLayer({
                id: entry.id,
                type: 'raster',
                source: entry.id,
                paint: { 'raster-opacity': REGISTRY.opacityOf(def), 'raster-fade-duration': fadeDuration() }
            });
        } else {
            map.setPaintProperty(entry.id, 'raster-opacity', REGISTRY.opacityOf(def));
        }
        var proxied = String(spec.tiles[0]).indexOf(proxyBase()) === 0;
        var perTile = String(spec.tiles[0]).indexOf('dl3d://') === 0;
        state.status[entry.id] = {
            state: 'on',
            mode: proxied ? 'proxy' : 'direct',
            perTile: perTile,
            host: (def.url || '').replace(/^https?:\/\//, '').split('/')[0],
            mirrored: false,
            kind: def.kind,
            label: (def.title && (def.title[lang()] || def.title.en)) || def.id,
            lidarKey: def.group === 'lidar' ? 'def:' + def.id : null,
            focused: focused
        };
        return { sourceIds: [entry.id], layerIds: [entry.id] };
    }

    function renderImage(entry) {
        var item = entry.item;
        var sourceId = entry.id + '-src';
        var layerId = entry.id;
        /* A historical image overlay (the free Josephine sheet) is moved in 2D
         * by the same pane transform as the tiled sheets; in 3D its four
         * corners carry that offset. */
        var imageShift = shiftOfItem(item);
        var coordinates = MIRROR.shiftCoordinates
            ? MIRROR.shiftCoordinates(item.coordinates, imageShift)
            : item.coordinates;
        var existing = map.getSource(sourceId);
        var changed = true;
        try {
            if (existing && existing.coordinates) {
                changed = JSON.stringify(existing.coordinates) !== JSON.stringify(coordinates) ||
                    (existing.url || '') !== item.url;
            }
        } catch (e) { changed = true; }
        if (existing && changed) { removeRendered(entry.id); }
        if (!map.getSource(sourceId)) {
            map.addSource(sourceId, { type: 'image', url: item.url, coordinates: coordinates });
            map.addLayer({
                id: layerId,
                type: 'raster',
                source: sourceId,
                paint: Object.assign({ 'raster-opacity': item.opacity == null ? 1 : item.opacity }, MIRRORED_RASTER_PAINT)
            });
        } else if (map.getLayer(layerId)) {
            map.setPaintProperty(layerId, 'raster-opacity', item.opacity == null ? 1 : item.opacity);
        }
        state.status[entry.id] = {
            state: 'on', mode: 'direct', kind: 'image-overlay', mirrored: true, label: item.label,
            pane: item.pane || null,
            shift: hasShiftOf(imageShift) ? { x: imageShift.x, y: imageShift.y } : null
        };
        return { sourceIds: [sourceId], layerIds: [layerId] };
    }

    function renderHeat(entry) {
        var item = entry.item;
        var sourceId = entry.id + '-src';
        var layerId = entry.id;
        if (map.getSource(sourceId)) {
            setSourceData(sourceId, item.geojson);
        } else {
            map.addSource(sourceId, { type: 'geojson', data: item.geojson });
            state.sourceData[sourceId] = item.geojson;
        }
        if (!map.getLayer(layerId)) {
            var paint = {
                'heatmap-weight': ['coalesce', ['get', 'w'], 1],
                'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 0, 1, 12, 2.4],
                'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 0, Math.max(2, item.heat.radius / 3), 12, item.heat.radius],
                'heatmap-opacity': item.opacity == null ? 0.85 : item.opacity,
                'heatmap-max': item.heat.max
            };
            if (item.heat.gradient) {
                /* leaflet.heat gradients are {stop: 'css colour'} → MapLibre uses
                 * a colour ramp on heatmap-color at fixed stops. */
                var stops = Object.keys(item.heat.gradient).map(Number).sort(function (a, b) { return a - b; });
                if (stops.length >= 2) {
                    var ramp = ['interpolate', ['linear'], ['heatmap-density']];
                    stops.forEach(function (stop) {
                        ramp.push(Math.max(0, Math.min(1, stop)));
                        ramp.push(String(item.heat.gradient[String(stop)]));
                    });
                    paint['heatmap-color'] = ramp;
                }
            }
            map.addLayer({ id: layerId, type: 'heatmap', source: sourceId, paint: paint });
        } else {
            map.setPaintProperty(layerId, 'heatmap-opacity', item.opacity == null ? 0.85 : item.opacity);
        }
        state.status[entry.id] = { state: 'on', mode: 'direct', kind: 'heatmap', mirrored: true, label: item.label };
        return { sourceIds: [sourceId], layerIds: [layerId] };
    }

    /* MapLibre's style validation refuses a layer whose paint carries a
     * property of another layer type (a 'line-color' inside a fill paint
     * dropped the Archeological Report's fill layer in real browsers while
     * every headless stub accepted it). Keep each paint inside its own
     * namespace, so a stray key from any present or future bridge costs
     * that one property, never the whole layer. */
    function paintForType(paint, type) {
        var out = {};
        Object.keys(paint || {}).forEach(function (key) {
            if (key.indexOf(type + '-') === 0) out[key] = paint[key];
        });
        return out;
    }

    function vectorLayersFor(entry, sourceId) {
        var item = entry.item;
        var paints = item.paints || { line: {}, fill: {}, circle: {}, layout: {} };
        var layout = paints.layout || {};
        var types = item.types || [];
        var ids = [];
        var hasPolygon = types.some(function (t) { return /Polygon/.test(t); });
        var hasLine = types.some(function (t) { return /LineString|MultiLineString/.test(t); });
        var hasPoint = types.some(function (t) { return /Point/.test(t); });
        var hasCircle = item.circle === true;
        /* Per-feature paint (heritage bridge): each feature carries its own
         * colour/radius (layer-0 green vs layer-6 red sites, 600 m radii as
         * polygons), so the single Leaflet paint becomes a fallback coalesce. */
        var fillPaint = paints.fill, linePaint = paints.line, circlePaint = paints.circle;
        if (item.perFeature) {
            fillPaint = Object.assign({}, paints.fill, {
                'fill-color': ['coalesce', ['get', 'fillColor'], ['get', 'color'], paints.fill['fill-color'] || '#3388ff'],
                'fill-opacity': ['coalesce', ['get', 'fillOpacity'], paints.fill['fill-opacity'] == null ? 0.2 : paints.fill['fill-opacity']]
            });
            linePaint = Object.assign({}, paints.line, {
                'line-color': ['coalesce', ['get', 'color'], paints.line['line-color'] || '#3388ff'],
                'line-opacity': ['coalesce', ['get', 'opacity'], paints.line['line-opacity'] == null ? 1 : paints.line['line-opacity']],
                'line-width': ['coalesce', ['get', 'weight'], paints.line['line-width'] == null ? 2 : paints.line['line-width']]
            });
            circlePaint = Object.assign({}, paints.circle, {
                'circle-color': ['coalesce', ['get', 'fillColor'], ['get', 'color'], paints.circle['circle-color'] || '#3388ff'],
                'circle-stroke-color': ['coalesce', ['get', 'color'], paints.circle['circle-stroke-color'] || '#3388ff'],
                'circle-radius': ['coalesce', ['get', 'radius'], paints.circle['circle-radius'] == null ? 5 : paints.circle['circle-radius']],
                'circle-opacity': ['coalesce', ['get', 'fillOpacity'], paints.circle['circle-opacity'] == null ? 0.9 : paints.circle['circle-opacity']]
            });
        }

        fillPaint = paintForType(fillPaint, 'fill');
        linePaint = paintForType(linePaint, 'line');
        circlePaint = paintForType(circlePaint, 'circle');
        if (hasPolygon) {
            var fillId = entry.id + '-fill';
            if (!map.getLayer(fillId)) {
                map.addLayer({ id: fillId, type: 'fill', source: sourceId, filter: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false], paint: fillPaint });
            } else {
                setPaint(fillId, fillPaint);
            }
            ids.push(fillId);
        }
        if (hasPolygon || hasLine) {
            var lineId = entry.id + '-line';
            if (!map.getLayer(lineId)) {
                map.addLayer({ id: lineId, type: 'line', source: sourceId, paint: linePaint, layout: layout });
            } else {
                setPaint(lineId, linePaint);
                setLayout(lineId, layout);
            }
            ids.push(lineId);
        }
        if (hasPoint) {
            var circleId = entry.id + '-circle';
            var pointFilter = item.perFeature || (item.icons && Object.keys(item.icons).length)
                ? ['all', ['==', ['geometry-type'], 'Point'], ['!', ['has', 'iconId']], ['!', ['has', 'noDot']]]
                : null;
            if (!map.getLayer(circleId)) {
                var circleSpec = {
                    id: circleId, type: 'circle', source: sourceId,
                    paint: item.perFeature ? circlePaint
                        : (hasCircle ? paints.circle : Object.assign({}, paints.circle, { 'circle-opacity': 0.85 }))
                };
                if (pointFilter) circleSpec.filter = pointFilter;
                map.addLayer(circleSpec);
            } else {
                setPaint(circleId, item.perFeature ? circlePaint
                    : (hasCircle ? paints.circle : Object.assign({}, paints.circle, { 'circle-opacity': 0.85 })));
            }
            ids.push(circleId);
            /* Pins inside a GeoJSON (DARE markers via pointToLayer) and any
             * per-feature labels: same symbol treatment as plain markers. */
            markerSymbolLayers(entry, sourceId, item, { suffix: '' }).forEach(function (id) { ids.push(id); });
        }
        return ids;
    }

    /** Live 2D edits (colour chip, opacity slider) reach the 3D layer too. */
    function setPaint(layerId, paint) {
        Object.keys(paint || {}).forEach(function (key) {
            try { map.setPaintProperty(layerId, key, paint[key]); } catch (e) { /* ignore */ }
        });
    }

    function setLayout(layerId, layout) {
        Object.keys(layout || {}).forEach(function (key) {
            try { map.setLayoutProperty(layerId, key, layout[key]); } catch (e) { /* ignore */ }
        });
    }

    function renderVector(entry) {
        var item = entry.item;
        var sourceId = entry.id + '-src';
        if (map.getSource(sourceId)) {
            setSourceData(sourceId, item.geojson);
        } else {
            map.addSource(sourceId, { type: 'geojson', data: item.geojson });
            state.sourceData[sourceId] = item.geojson;
        }
        var layerIds = vectorLayersFor(entry, sourceId);
        state.status[entry.id] = { state: 'on', mode: 'direct', kind: 'vector', mirrored: true, label: item.label, features: (item.geojson.features || []).length };
        return { sourceIds: [sourceId], layerIds: layerIds, interactive: true };
    }

    function ensureImage(url, done) {
        if (!url) return null;
        var id = 'm3d-icon-' + String(url).replace(/[^A-Za-z0-9]/g, '_').slice(-64);
        if (state.images[id]) return id;
        if (state.pendingImages[id]) return null;
        state.pendingImages[id] = true;
        map.loadImage(url).then(function (image) {
            if (!state.pendingImages[id]) return;
            if (!map.hasImage(id)) {
                try { map.addImage(id, image.data); } catch (e) { /* ignore */ }
            }
            state.images[id] = true;
            delete state.pendingImages[id];
            if (done) done();
        }).catch(function () {
            delete state.pendingImages[id];
            state.images[id] = false;
        });
        return null;
    }

    function markerSourceData(item) {
        /* Markers are one source per layer so a big dataset stays one upload. */
        return item.geojson;
    }


    /* Symbol (per-feature icon) + label layers for a point source whose
     * features carry iconId/label/noDot (mirror contract). Used by markers,
     * clusters and GeoJSON point layers alike (DARE glyphs, OSM Places
     * labels, event pins): the icon comes from the feature, never from the
     * first feature of the bundle. Returns layer ids created/ensured. */
    function markerSymbolLayers(entry, sourceId, item, opts) {
        opts = opts || {};
        var ids = [];
        var icons = item.icons || {};
        var iconIds = Object.keys(icons);
        var ready = iconIds.length > 0;
        iconIds.forEach(function (id) {
            if (!ensureImage(icons[id].url, function () { scheduleSync(); })) ready = false;
        });
        if (ready && iconIds.length) {
            var symbolId = entry.id + opts.suffix + '-icon';
            var layout = {
                'icon-image': ['image', ['get', 'iconId']],
                'icon-size': 1,
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'icon-anchor': 'center'
            };
            if (!map.getLayer(symbolId)) {
                map.addLayer({ id: symbolId, type: 'symbol', source: sourceId,
                    filter: ['has', 'iconId'], layout: layout });
            }
            ids.push(symbolId);
        }
        var labelId = entry.id + opts.suffix + '-label';
        if (!map.getLayer(labelId)) {
            map.addLayer({
                id: labelId, type: 'symbol', source: sourceId,
                filter: ['all', ['has', 'label'], ['!=', ['get', 'label'], '']],
                layout: {
                    'text-field': ['get', 'label'],
                    'text-size': 11,
                    'text-offset': [0, 1.1],
                    'text-anchor': 'top',
                    'text-allow-overlap': false,
                    'text-optional': true
                },
                paint: { 'text-color': '#ffffff', 'text-halo-color': '#111827', 'text-halo-width': 1.2 }
            });
        }
        ids.push(labelId);
        return ids;
    }

    function renderMarkers(entry, tries) {
        tries = tries || 0;
        var item = entry.item;
        var sourceId = entry.id + '-src';
        var data = markerSourceData(item);
        if (map.getSource(sourceId)) {
            setSourceData(sourceId, data);
        } else {
            map.addSource(sourceId, { type: 'geojson', data: data });
            state.sourceData[sourceId] = data;
        }
        var ids = [];
        /* Fallback dot: only for features with no icon of their own and not
         * label-only (OSM Places anchors must not sprout invented pins). */
        var circleId = entry.id + '-dot';
        if (!map.getLayer(circleId)) {
            map.addLayer({
                id: circleId, type: 'circle', source: sourceId,
                filter: ['all', ['!', ['has', 'iconId']], ['!', ['has', 'noDot']]],
                paint: {
                    'circle-radius': 5,
                    'circle-color': '#f59e0b',
                    'circle-stroke-color': '#1f2937',
                    'circle-stroke-width': 1.5,
                    'circle-opacity': item.opacity == null ? 0.95 : item.opacity
                }
            });
        } else {
            map.setPaintProperty(circleId, 'circle-opacity', item.opacity == null ? 0.95 : item.opacity);
        }
        ids.push(circleId);
        markerSymbolLayers(entry, sourceId, item, { suffix: '' }).forEach(function (id) { ids.push(id); });
        state.status[entry.id] = { state: 'on', mode: 'direct', kind: 'marker', mirrored: true, label: item.label };
        return { sourceIds: [sourceId], layerIds: ids, interactive: true };
    }

    function renderCluster(entry) {
        var item = entry.item;
        var sourceId = entry.id + '-src';
        var spec = {
            type: 'geojson',
            data: item.geojson,
            cluster: true,
            clusterRadius: item.cluster.radius,
            clusterMaxZoom: Math.max(0, Math.min(20, item.cluster.maxZoom))
        };
        if (map.getSource(sourceId)) {
            setSourceData(sourceId, item.geojson);
            try { map.getSource(sourceId).setClusterOptions({ clusterRadius: spec.clusterRadius, clusterMaxZoom: spec.clusterMaxZoom }); } catch (e) { /* ignore */ }
        } else {
            map.addSource(sourceId, spec);
            state.sourceData[sourceId] = item.geojson;
        }
        var ids = [];
        var ringId = entry.id + '-ring';
        var countId = entry.id + '-count';
        var dotId = entry.id + '-dot';
        if (!map.getLayer(ringId)) {
            map.addLayer({
                id: ringId, type: 'circle', source: sourceId, filter: ['has', 'point_count'],
                paint: {
                    'circle-color': '#2b6cb0',
                    'circle-opacity': 0.55,
                    'circle-radius': ['step', ['get', 'point_count'], 14, 10, 18, 100, 24],
                    'circle-stroke-color': '#ffffff',
                    'circle-stroke-width': 1.2
                }
            });
            map.addLayer({
                id: countId, type: 'symbol', source: sourceId, filter: ['has', 'point_count'],
                layout: {
                    'text-field': ['get', 'point_count_abbreviated'],
                    'text-size': 11,
                    'text-allow-overlap': true
                },
                paint: { 'text-color': '#ffffff' }
            });
            map.addLayer({
                id: dotId, type: 'circle', source: sourceId,
                filter: ['all', ['!', ['has', 'point_count']], ['!', ['has', 'iconId']], ['!', ['has', 'noDot']]],
                paint: {
                    'circle-radius': 5,
                    'circle-color': '#f59e0b',
                    'circle-stroke-color': '#1f2937',
                    'circle-stroke-width': 1.2,
                    'circle-opacity': item.opacity == null ? 0.95 : item.opacity
                }
            });
        }
        ids.push(ringId, countId, dotId);
        markerSymbolLayers(entry, sourceId, item, { suffix: '' }).forEach(function (id) { ids.push(id); });
        state.status[entry.id] = {
            state: 'on', mode: 'direct', kind: 'cluster', mirrored: true,
            label: item.label, features: (item.geojson.features || []).length
        };
        return { sourceIds: [sourceId], layerIds: ids, interactive: true, clustered: true };
    }

    var popup = null;
    function showPopup(html, lngLat) {
        if (!html) return;
        try {
            if (!popup && MAPLIBRE && MAPLIBRE.Popup) {
                popup = new MAPLIBRE.Popup({ closeButton: true, maxWidth: '340px', className: 'm3d-popup' });
            }
            if (!popup) return;
            popup.setLngLat(lngLat).setHTML(html).addTo(map);
        } catch (e) { /* ignore */ }
    }

    function pickInteractiveFeature(features) {
        if (!features || !features.length) return null;
        var withPopup = [];
        for (var i = 0; i < features.length; i += 1) {
            var p = (features[i] && features[i].properties) || {};
            if (p.popup) withPopup.push(features[i]);
        }
        if (withPopup.length === 1) return withPopup[0];
        if (withPopup.length > 1) {
            withPopup.sort(function (a, b) {
                var ra = Number(a.properties && a.properties.radiusM);
                var rb = Number(b.properties && b.properties.radiusM);
                if (isFinite(ra) && isFinite(rb) && ra !== rb) return ra - rb;
                return 0;
            });
            return withPopup[0];
        }
        for (var j = 0; j < features.length; j += 1) {
            var pj = (features[j] && features[j].properties) || {};
            if (pj.kind !== 'radius' && pj.kind !== 'exclusion') return features[j];
        }
        return features[0];
    }

    function bindInteractions(entry, rendered) {
        if (!rendered.interactive || !rendered.layerIds) return;
        var alreadyBound = state.bound[entry.id] || [];
        if (alreadyBound.join(',') === rendered.layerIds.join(',')) return;
        state.bound[entry.id] = rendered.layerIds.slice();
        rendered.layerIds.forEach(function (layerId) {
            if (alreadyBound.indexOf(layerId) !== -1) return;
            map.on('click', layerId, function (event) {
                var feature = pickInteractiveFeature(event && event.features);
                if (!feature) return;
                var props = feature.properties || {};
                if (rendered.clustered && props.cluster) {
                    var source = map.getSource(entry.id + '-src');
                    if (source && source.getClusterExpansionZoom) {
                        source.getClusterExpansionZoom(props.cluster_id).then(function (zoom) {
                            map.easeTo({ center: feature.geometry.coordinates, zoom: zoom });
                        }).catch(function () { /* ignore */ });
                    }
                    return;
                }
                var html = props.popup;
                if (!html && props.icon && props.icon.html) html = props.icon.html;
                if (!html) {
                    /* 'radius' and 'exclusion' are shapes without a popup: the
                     * heritage circles and the Archaeological Potential red mask. */
                    if (props.kind === 'radius' || props.kind === 'exclusion') return;
                    var keys = Object.keys(props).filter(function (k) { return k !== 'popup' && k !== 'icon'; });
                    if (!keys.length) return;
                    html = '<div class="m3d-popup-body">' + keys.slice(0, 12).map(function (k) {
                        return '<div><b>' + escapeHtml(k) + ':</b> ' + escapeHtml(String(props[k])).slice(0, 200) + '</div>';
                    }).join('') + '</div>';
                }
                var popupPos = (feature.geometry && feature.geometry.type === 'Point' && Array.isArray(feature.geometry.coordinates))
                    ? feature.geometry.coordinates
                    : (event.lngLat || (isFinite(Number(props.lng)) && isFinite(Number(props.lat))
                        ? [Number(props.lng), Number(props.lat)] : null));
                showPopup(html, popupPos);
            });
            map.on('mouseenter', layerId, function () { map.getCanvas().style.cursor = 'pointer'; });
            map.on('mouseleave', layerId, function () { map.getCanvas().style.cursor = ''; });
        });
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  SYNC — mirror the 2D map into the 3D deck, then re-assert the order
     * ═══════════════════════════════════════════════════════════════════════ */
    function collectMirror() {
        var lmap = leafletMap();
        if (!lmap) return;
        var result = MIRROR.collect(lmap);
        /* Whatever the deck budget had to leave out is reported once, so a layer
         * that is visible in 2D and missing in 3D explains itself in
         * status().errors instead of being silently absent. */
        (result.capped || []).forEach(function (line) {
            if (state.cappedSeen[line]) return;
            state.cappedSeen[line] = true;
            pushError(line);
        });
        state.mirror = result;
    }

    /**
     * One guarded sync pass.
     *
     * Returns true only when the whole pass really ran. The 1.5 s signature
     * poll commits the signature only on a successful pass: a throw used to
     * mark the deck “up to date” and froze it on the previous plan until some
     * unrelated map change — the sheet kept swapping the 2D layers while the
     * 3D view never moved (“changing the basemap does nothing”).
     */
    function runSync(reason) {
        if (!map || !state.open) return false;
        try {
            return syncLayers() !== false;
        } catch (e) {
            var msg = String((e && e.message) || e);
            pushError('sync' + (reason ? ' [' + reason + ']' : '') + ': ' + msg);
            console.warn('[Map3D] sync pass failed' + (reason ? ' (' + reason + ')' : '') + ':', e);
            return false;
        }
    }

    // Global Heritage is a sibling MapLibre canvas, not a Leaflet layer: the
    // Leaflet mirror cannot discover it. Re-create its *vector-tile layers* in
    // this terrain map (not a flat image overlay) so the DEM molds their points
    // and shapes exactly like every other terrain-draped MapLibre layer.
    function syncGlobalHeritage() {
        var heritage = root.DetectLabHeritage;
        var groups = heritage && heritage.snapshot3D ? heritage.snapshot3D() : [];
        var wanted = {}, sources = {};
        groups.forEach(function (group) {
            group.layers.forEach(function (layer) {
                wanted[layer.id] = layer;
                sources[layer.source] = layer.sourceSpec;
            });
        });
        var style = map.getStyle();
        (style.layers || []).filter(function (layer) {
            return layer.id.indexOf('m3d-heritage-') === 0 && !wanted[layer.id];
        }).forEach(function (layer) { map.removeLayer(layer.id); });
        Object.keys(style.sources || {}).filter(function (id) {
            return id.indexOf('m3d-heritage-source-') === 0 && !sources[id];
        }).forEach(function (id) { map.removeSource(id); });
        var order = [];
        groups.forEach(function (group) {
            group.layers.forEach(function (layer) {
                if (!map.getSource(layer.source)) map.addSource(layer.source, layer.sourceSpec);
                if (!map.getLayer(layer.id)) {
                    var spec = {id:layer.id, source:layer.source, type:layer.type,
                        'source-layer':layer['source-layer'], paint:layer.paint,
                        layout:layer.layout, filter:layer.filter};
                    if (layer.minzoom != null) spec.minzoom = layer.minzoom;
                    if (layer.maxzoom != null) spec.maxzoom = layer.maxzoom;
                    map.addLayer(spec);
                } else {
                    /* Both setters are no-ops in MapLibre when the value is
                     * unchanged; the visibility is only written when it has to
                     * change, so a steady-state sync touches nothing. */
                    map.setFilter(layer.id, layer.filter);
                    var visible = typeof map.getLayoutProperty !== 'function' ||
                        map.getLayoutProperty(layer.id, 'visibility') === 'visible';
                    if (!visible) map.setLayoutProperty(layer.id, 'visibility', 'visible');
                }
                order.push(layer.id);
            });
        });
        // applyDeck orders the normal 2D mirror first. Heritage sits above it,
        // but inside the SAME pitched MapLibre terrain canvas — and only the
        // layers that are not already there are moved (see restack).
        restack(order, true);
        return groups;
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  OPENFREEMAP LIBERTY — the "OpenStreetMap" basemap in 3D
     * -----------------------------------------------------------------------
     *  Liberty is a vector style, not a picture. The 2D layer draws it into
     *  tile canvases with a hidden MapLibre map (js/basemap-sources.js) and
     *  is skipped by the mirror (`_dl3dSkip`), so here the style's own
     *  sources and layers are installed on the 3D map instead: ids prefixed
     *  (they can never collide with the deck's), inserted at the basemap slot
     *  — right above the background, under every mirrored layer. The style
     *  carries the glyphs and the sprite the 3D style has none of; both are
     *  installed first. Everything is removed again when another basemap is
     *  chosen. (Iconem's terrain-viewer, VectorBasemapLayer.tsx.)
     * ═══════════════════════════════════════════════════════════════════════ */
    var LIBERTY_PREFIX = 'ofm-liberty-';
    var LIBERTY_OPACITY = {
        background: 'background-opacity', fill: 'fill-opacity', line: 'line-opacity',
        symbol: 'icon-opacity', raster: 'raster-opacity', 'fill-extrusion': 'fill-extrusion-opacity'
    };
    var liberty3d = { on: false, busy: false, failures: 0, token: 0, layers: [], sources: [], sprite: null, alpha: null, paint: {} };

    function resetLiberty3D() {
        liberty3d.token += 1;                   /* an install in flight is cancelled */
        liberty3d.on = false;
        liberty3d.busy = false;
        liberty3d.failures = 0;
        liberty3d.layers = [];
        liberty3d.sources = [];
        liberty3d.sprite = null;
        liberty3d.alpha = null;
        liberty3d.paint = {};
    }

    /** The basemap opacity the Raster Basemap fold put on the 2D pane, times
     *  this view's own basemap opacity. */
    function libertyOpacity() {
        var value = 1;
        try {
            var lmap = leafletMap();
            var pane = lmap && typeof lmap.getPane === 'function' ? lmap.getPane('pane_satellite') : null;
            var paneValue = pane && pane.style ? parseFloat(pane.style.opacity) : NaN;
            if (!isNaN(paneValue)) value = Math.max(0, Math.min(1, paneValue));
        } catch (e) { /* the 2D map is not there: fully opaque */ }
        return Math.max(0, Math.min(1, value * state.basemapAlpha));
    }

    /** A style opacity × the basemap opacity (the style's own values stay). */
    function libertyFade(own, alpha) {
        if (typeof own === 'number') return own * alpha;
        if (Array.isArray(own)) return ['*', own, alpha];
        return alpha;
    }

    function applyLibertyOpacity(alpha) {
        if (!liberty3d.on || !map || alpha === liberty3d.alpha) return;
        liberty3d.alpha = alpha;
        liberty3d.layers.forEach(function (id) {
            var spec = map.getLayer(id);
            if (!spec) return;
            var props = spec.type === 'symbol' ? ['icon-opacity', 'text-opacity'] : [LIBERTY_OPACITY[spec.type]];
            props.forEach(function (prop) {
                if (!prop) return;
                var own = liberty3d.paint[id] ? liberty3d.paint[id][prop] : undefined;
                try { map.setPaintProperty(id, prop, libertyFade(own, alpha)); } catch (e) { /* the layer went away */ }
            });
        });
    }

    /** An image name read from the sprite added under `id`: "bus_11" →
     *  "id:bus_11", tokens kept. (lib/style-overlay.ts in the viewer.) */
    function libertyImageName(value, id) {
        var named = function (v) { return (typeof v === 'string' && v.trim() !== '') ? id + ':' + v : v; };
        if (typeof value === 'string') return named(value);
        if (Array.isArray(value)) {
            var op = value[0], args = value.slice(1);
            var each = function (pick) { return [op].concat(args.map(function (a, i) { return pick(i) ? libertyImageName(a, id) : a; })); };
            switch (op) {
                case 'literal': return value;
                case 'image': return ['image', libertyImageName(args[0], id)];
                case 'coalesce': return each(function () { return true; });
                case 'match': return each(function (i) { return i > 0 && (i % 2 === 0 || i === args.length - 1); });
                case 'case': return each(function (i) { return i % 2 === 1 || i === args.length - 1; });
                case 'step': return each(function (i) { return i > 0 && i % 2 === 1; });
                case 'let': return each(function (i) { return i === args.length - 1; });
                default: return ['concat', id + ':', value];
            }
        }
        if (value && typeof value === 'object') {
            var out = Object.assign({}, value);
            if (Array.isArray(out.stops)) out.stops = out.stops.map(function (stop) { return [stop[0], libertyImageName(stop[1], id)]; });
            if (out.default !== undefined) out.default = libertyImageName(out.default, id);
            return out;
        }
        return value;
    }

    function libertyLayerSpec(layer, spriteId) {
        var spec = Object.assign({}, layer);
        spec.id = LIBERTY_PREFIX + layer.id;
        if (spec.source) spec.source = LIBERTY_PREFIX + spec.source;
        if (spriteId && spriteId !== 'default') {
            var patch = function (group, names) {
                if (!group) return group;
                var out = Object.assign({}, group);
                names.forEach(function (name) { if (out[name] !== undefined) out[name] = libertyImageName(out[name], spriteId); });
                return out;
            };
            spec.layout = patch(spec.layout, ['icon-image']);
            spec.paint = patch(spec.paint, ['fill-pattern', 'line-pattern', 'fill-extrusion-pattern', 'background-pattern']);
        }
        return spec;
    }

    function installLiberty3D(style) {
        if (!map || typeof map.getStyle !== 'function' || !map.getStyle()) return;
        var order = typeof map.getLayersOrder === 'function' ? map.getLayersOrder() : [];
        var before;
        var labelsBefore;
        var shadeAt = order.indexOf(LIDAR_SHADE_LAYER);
        for (var i = 0; i < order.length; i += 1) {
            /* Above the background AND the white underbase: Liberty is a
             * basemap, and a basemap that sat under the white layer would
             * never be seen. */
            if (order[i] === 'm3d-background' || order[i] === UNDERBASE_LAYER ||
                String(order[i]).indexOf(LIBERTY_PREFIX) === 0) continue;
            if (!before) before = order[i];
            /* Its labels go over the LiDAR hillshade (and stay under every
             * overlay): the first layer that is not Liberty's, after it. */
            if (shadeAt >= 0 && i > shadeAt) { labelsBefore = order[i]; break; }
        }
        /* Glyphs: the 3D style has none, and every Liberty label needs them. */
        if (typeof style.glyphs === 'string' && typeof map.setGlyphs === 'function' && typeof map.getGlyphs === 'function') {
            try { if (map.getGlyphs() !== style.glyphs) map.setGlyphs(style.glyphs); } catch (e) { /* labels stay undrawn */ }
        }
        /* Sprite: as the "default" one (image names unprefixed) when the map
         * has none; shared when the same sprite is already there; else under
         * an id of its own, its image names prefixed with it. */
        var spriteId = null;
        if (typeof style.sprite === 'string' && typeof map.addSprite === 'function') {
            try {
                var present = typeof map.getSprite === 'function' ? (map.getSprite() || []) : [];
                var same = present.filter(function (sp) { return sp && sp.url === style.sprite; })[0];
                if (same) {
                    spriteId = same.id;
                } else {
                    spriteId = present.some(function (sp) { return sp && sp.id === 'default'; }) ? LIBERTY_PREFIX + 'sprite' : 'default';
                    map.addSprite(spriteId, style.sprite);
                    liberty3d.sprite = spriteId;
                }
            } catch (e) { spriteId = null; }
        }
        Object.keys(style.sources || {}).forEach(function (id) {
            var sid = LIBERTY_PREFIX + id;
            try {
                if (!map.getSource(sid)) { map.addSource(sid, style.sources[id]); liberty3d.sources.push(sid); }
            } catch (e) { pushError('Liberty source ' + id + ': ' + ((e && e.message) || e)); }
        });
        (style.layers || []).forEach(function (layer) {
            var lid = LIBERTY_PREFIX + layer.id;
            if (map.getLayer(lid)) return;
            var spec = libertyLayerSpec(layer, spriteId);
            try {
                map.addLayer(spec, spec.type === 'symbol' && shadeAt >= 0 ? labelsBefore : before);
                liberty3d.layers.push(lid);
                var own = {};
                Object.keys(LIBERTY_OPACITY).forEach(function (type) {
                    var prop = LIBERTY_OPACITY[type];
                    if (spec.paint && spec.paint[prop] !== undefined) own[prop] = spec.paint[prop];
                });
                if (spec.paint && spec.paint['text-opacity'] !== undefined) own['text-opacity'] = spec.paint['text-opacity'];
                liberty3d.paint[lid] = own;
            } catch (e) { /* one unsupported layer must not sink the rest */ }
        });
        liberty3d.on = true;
        liberty3d.failures = 0;
        liberty3d.alpha = null;
        applyLibertyOpacity(libertyOpacity());
        /* Liberty fades itself, so the veil over the basemap is not needed. */
        applyBasemapAlpha();
    }

    function removeLiberty3D() {
        liberty3d.token += 1;
        liberty3d.busy = false;
        if (!liberty3d.on) return;
        if (map) {
            liberty3d.layers.slice().reverse().forEach(function (id) {
                try { if (map.getLayer(id)) map.removeLayer(id); } catch (e) { /* already gone */ }
            });
            liberty3d.sources.forEach(function (id) {
                try { if (map.getSource(id)) map.removeSource(id); } catch (e) { /* still in use */ }
            });
            if (liberty3d.sprite && typeof map.removeSprite === 'function') {
                try { map.removeSprite(liberty3d.sprite); } catch (e) { /* already gone */ }
            }
        }
        liberty3d.on = false;
        liberty3d.failures = 0;
        liberty3d.layers = [];
        liberty3d.sources = [];
        liberty3d.sprite = null;
        liberty3d.alpha = null;
        liberty3d.paint = {};
        /* A raster basemap is back in charge: the veil is its opacity again. */
        applyBasemapAlpha();
    }

    /** Called on every sync: installs Liberty when it is the basemap, removes
     *  it when it is not, and keeps its opacity in step with the fold's. */
    function syncLiberty3D() {
        if (!map) return;
        var basemaps = root.DetectLabBasemaps;
        var wanted = !!(basemaps && basemaps.liberty && typeof basemaps.liberty.style === 'function' && basemapKey() === 'osm');
        if (!wanted) { removeLiberty3D(); return; }
        if (liberty3d.on) { applyLibertyOpacity(libertyOpacity()); return; }
        if (liberty3d.busy) return;
        liberty3d.busy = true;
        var token = liberty3d.token;
        basemaps.liberty.style().then(function (style) {
            if (token !== liberty3d.token || !map || !state.open || basemapKey() !== 'osm') return;
            installLiberty3D(style);
        }).catch(function (error) {
            if (token !== liberty3d.token) return;
            liberty3d.failures += 1;
            pushError('OpenStreetMap (Liberty) could not be loaded: ' + ((error && error.message) || error));
            /* A blip is worth another try; a page that is simply offline is
             * not worth a request every 1.5 s. */
            if (liberty3d.failures <= 3) root.setTimeout(function () { if (state.open) scheduleSync(); }, 4000);
        }).then(function () {
            if (token === liberty3d.token) liberty3d.busy = false;
        });
    }

    function syncLayers() {
        if (!map || !state.open) return false;
        var ok = true;
        /* Each phase is guarded on purpose: a throw in one phase must not
         * abort the pass, or the deck stays frozen on the last good plan while
         * the 2D map keeps changing — which is exactly the reported “the
         * basemap does not change in 3D”. The mirror and the fallback are
         * non-fatal (a stale mirror still renders); a plan failure aborts this
         * pass and is reported as a failed sync so the poll retries it. */
        try { collectMirror(); } catch (e) { ok = false; pushError('mirror: ' + String((e && e.message) || e)); }
        try { ensureBaseFallback(); } catch (e) { ok = false; pushError('base fallback: ' + String((e && e.message) || e)); }

        var p = null;
        try { p = plan(); } catch (e) { ok = false; pushError('plan: ' + String((e && e.message) || e)); }
        if (!p) return ok;
        var wanted = {};
        p.entries.forEach(function (entry) { wanted[entry.id] = entry; });

        /* Remove what is gone (2D layer switched off / removed from the map). */
        Object.keys(state.rendered).forEach(function (id) {
            if (!wanted[id]) removeRendered(id);
        });

        p.entries.forEach(function (entry) {
            try {
                var rendered = null;
                if (entry.kind === 'registry') {
                    rendered = renderRegistryRaster(entry);
                } else if (entry.kind === 'raster') {
                    rendered = renderRaster(entry);
                } else if (entry.kind === 'image') {
                    rendered = renderImage(entry);
                } else if (entry.kind === 'vector') {
                    rendered = renderVector(entry);
                } else if (entry.kind === 'markers') {
                    rendered = renderMarkers(entry);
                } else if (entry.kind === 'cluster') {
                    rendered = renderCluster(entry);
                } else if (entry.kind === 'heat') {
                    rendered = renderHeat(entry);
                } else {
                    state.status[entry.id] = { state: 'unsupported', reason: entry.item && entry.item.reason };
                    return;
                }
                if (rendered) {
                    state.rendered[entry.id] = rendered;
                    entry.layerIds = rendered.layerIds;
                    bindInteractions(entry, rendered);
                }
            } catch (e) {
                state.status[entry.id] = { state: 'unsupported', reason: String((e && e.message) || e) };
                pushError(entry.id + ': ' + ((e && e.message) || e));
            }
        });

        /* A focus the deck could not draw is the “prepared disc, base map only”
         * report in its generic form. The bar still names the focus (it is
         * state the user chose), so without this line the only evidence was an
         * empty 3D view. Say it once per distinct reason, with the reason the
         * renderer recorded. */
        if (state.focus && !state.lidarOff) {
            var drawnFocus = Object.keys(state.status).some(function (id) {
                return !!(state.status[id] && state.status[id].focused);
            });
            if (!drawnFocus) {
                var note = (state.lidarNotes || [])[0];
                var why = (note && note.reason) || 'no matching 2D layer';
                var firstFocusLayer = focusLayers()[0] || {};
                var detail = (state.status['m3d-2d-' + (firstFocusLayer.key || '')] || {}).reason || '';
                var focusName = state.focus.label || firstFocusLayer.label ||
                    state.focus.key || firstFocusLayer.key || state.focus.defId;
                if (state.focusWarned !== why) {
                    state.focusWarned = why;
                    pushError('LiDAR focus “' + focusName +
                        '” is not on the 3D deck (' + why + (detail ? ': ' + detail : '') + ')');
                }
            } else {
                state.focusWarned = null;
            }
        }

        try { applyDeck(p); } catch (e) { ok = false; pushError('deck order: ' + String((e && e.message) || e)); }
        try { syncGlobalHeritage(); } catch (e) { ok = false; pushError('Heritage 3D: ' + String((e && e.message) || e)); }
        try { syncLiberty3D(); } catch (e) { ok = false; pushError('Liberty: ' + String((e && e.message) || e)); }
        try {
            watchSourceHealth();
            syncAttribution();
            refreshFocusRow();
        } catch (e) { ok = false; pushError('sync finish: ' + String((e && e.message) || e)); }
        state.lastSync = Date.now();
        state.syncCount++;
        return ok;
    }

    /**
     * The one place the 3D stack is decided:
     *
     *   background ▸ base map ▸ every 2D layer in its pane order ▸ vectors ▸
     *   markers/labels/clusters ▸ heatmaps ▸ image overlays
     *
     * Pure function of what exists — `entries` are already sorted by the 2D
     * pane z-index — so the order is re-asserted the same way after every
     * basemap switch, style reload or toggle. Exposed for the tests.
     */
    function computeDeckOrder(entries, present) {
        var order = [];
        if (present['m3d-background']) order.push('m3d-background');
        /* White, under every basemap layer: what a 0 % basemap leaves on the
         * sphere. */
        if (present[UNDERBASE_LAYER]) order.push(UNDERBASE_LAYER);
        /* The LiDAR hillshade sits above the basemap (the 2D basemap panes are
         * below z 500) and under every overlay and every label. */
        var shadeAt = order.length;
        entries.slice().sort(function (a, b) {
            var za = a.z == null ? 1000 : a.z;
            var zb = b.z == null ? 1000 : b.z;
            if (za !== zb) return za - zb;
            return (a.seq == null ? 0 : a.seq) - (b.seq == null ? 0 : b.seq);
        }).forEach(function (entry) {
            (entry.layerIds || [entry.id]).forEach(function (id) {
                if (present[id]) order.push(id);
            });
            if ((entry.z == null ? 1000 : entry.z) < 500) shadeAt = order.length;
        });
        /* Over the basemap, in this order: the white veil (this view's basemap
         * opacity), then the LiDAR hillshade. */
        if (present[BASEMAP_VEIL_LAYER]) { order.splice(shadeAt, 0, BASEMAP_VEIL_LAYER); shadeAt += 1; }
        if (present[LIDAR_SHADE_LAYER]) order.splice(shadeAt, 0, LIDAR_SHADE_LAYER);
        var seen = {};
        return order.filter(function (id) {
            if (seen[id]) return false;
            seen[id] = true;
            return true;
        });
    }

    /** Deterministic stacking: bottom → top, asserted with the fewest moves. */
    /* ═══════════════════════════════════════════════════════════════════════
     *  THE DISC, DRAWN — so “where does the LiDAR end, and why?” is answerable
     * -----------------------------------------------------------------------
     *  A clipped raster with no outline reads as a broken layer: the user pans,
     *  the LiDAR stops, and nothing says that this was the prepared disc. The
     *  outline (plus the label in the 3D bar) is what turns it into a decision.
     * ═══════════════════════════════════════════════════════════════════════ */
    var FOCUS_SOURCE = 'm3d-lidar-disc';
    var FOCUS_LINE = 'm3d-lidar-disc-line';

    function refreshFocusOutline() {
        if (!map) return;
        var focus = state.focus;
        /* The outline stands for the disc that was prepared — a whole-layer
         * focus has no edge to draw, so it draws none. */
        var wanted = !!(focus && focus.lidarOff !== true && !state.lidarOff &&
            focusScope(focus) === 'disc' && focus.mask && MIRROR.disc && MIRROR.disc.geojson);
        var data = wanted ? MIRROR.disc.geojson(focus.mask, 96) : null;
        if (!wanted || !data) {
            try { if (map.getLayer(FOCUS_LINE)) map.removeLayer(FOCUS_LINE); } catch (e) { /* ignore */ }
            try { if (map.getSource(FOCUS_SOURCE)) map.removeSource(FOCUS_SOURCE); } catch (e) { /* ignore */ }
            delete state.sourceData[FOCUS_SOURCE];
            return;
        }
        try {
            if (!map.getSource(FOCUS_SOURCE)) {
                map.addSource(FOCUS_SOURCE, { type: 'geojson', data: data });
            } else {
                /* Through the shared upload gate, like every other GeoJSON this
                 * view has: the disc only moves when the user moves it. */
                setSourceData(FOCUS_SOURCE, data);
            }
            if (!map.getLayer(FOCUS_LINE)) {
                map.addLayer({
                    id: FOCUS_LINE,
                    type: 'line',
                    source: FOCUS_SOURCE,
                    paint: {
                        'line-color': '#c8a96e',
                        'line-width': 2,
                        'line-dasharray': [2, 2],
                        'line-opacity': 0.9
                    }
                });
            }
        } catch (e) { /* a broken outline never blocks the deck */ }
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  RESTACKING — moveLayer only when the order really differs
     * -----------------------------------------------------------------------
     *  MapLibre's moveLayer() marks the style changed even when the layer is
     *  already where it is asked to go, and EVERY style change makes the
     *  terrain handler drop all draped tiles (Map._handleTerrainDataEvent →
     *  releaseAllRTT). Re-asserting the whole order on every sync therefore
     *  released the relief textures on every pan, rotate and panel click: the
     *  flicker.
     *
     *  restack() compares the wanted order (bottom → top) with the style's own
     *  (map.getLayersOrder()) and moves only the layers that are out of place
     *  — none at all in the steady state. Returns the number of moves.
     *
     *  toTop: the group must also sit above every other layer in the style
     *  (Global Heritage). Otherwise only the relative order of `order` is
     *  constrained, and layers that are not in it keep their place.
     * ═══════════════════════════════════════════════════════════════════════ */
    function restack(order, toTop) {
        if (!map || !order || !order.length) return 0;
        var live = order.filter(function (id) { return !!map.getLayer(id); });
        if (!live.length) return 0;
        var current = typeof map.getLayersOrder === 'function' ? map.getLayersOrder() : null;
        if (!current) {
            /* An SDK without getLayersOrder (or a test double): the old way. */
            for (var i = live.length - 1; i >= 0; i -= 1) {
                var above = i === live.length - 1 ? null : live[i + 1];
                try { map.moveLayer(live[i], above || undefined); } catch (e) { /* ignore */ }
            }
            return live.length;
        }
        var inOrder = {};
        live.forEach(function (id) { inOrder[id] = true; });
        /* What the order is now: every layer for a toTop group, else only the
         * wanted ones. Kept in step with each move, so a layer that an earlier
         * move already put in place is not moved again. */
        var sim = toTop ? current.slice() : current.filter(function (id) { return inOrder[id]; });
        var moves = 0;
        for (var j = live.length - 1; j >= 0; j -= 1) {
            var id = live[j];
            var at = sim.indexOf(id);
            var inPlace = j === live.length - 1
                ? at === sim.length - 1
                : (at >= 0 && at < sim.length - 1 && sim[at + 1] === live[j + 1]);
            if (inPlace) continue;
            var before = j === live.length - 1 ? undefined : live[j + 1];
            try { map.moveLayer(id, before); } catch (e) { continue; }
            moves += 1;
            if (at >= 0) sim.splice(at, 1);
            sim.splice(before ? sim.indexOf(before) : sim.length, 0, id);
        }
        return moves;
    }

    function applyDeck(p) {
        if (!map) return;
        refreshFocusOutline();
        var present = { 'm3d-background': !!map.getLayer('m3d-background') };
        present[UNDERBASE_LAYER] = !!map.getLayer(UNDERBASE_LAYER);
        present[BASEMAP_VEIL_LAYER] = !!map.getLayer(BASEMAP_VEIL_LAYER);
        present[LIDAR_SHADE_LAYER] = !!map.getLayer(LIDAR_SHADE_LAYER);
        var entries = p.entries.slice().sort(function (a, b) {
            if (a.z !== b.z) return a.z - b.z;
            return a.seq - b.seq;
        });
        /* The registry's boot fallback (no 2D basemap yet) is a basemap too:
         * it takes the basemap slot, under the veil. */
        if (map.getLayer('base.imagery')) {
            entries.unshift({ id: 'base.imagery', layerIds: ['base.imagery'], z: 398, seq: -1 });
        }
        entries.forEach(function (entry) {
            (entry.layerIds || [entry.id]).forEach(function (id) {
                if (map.getLayer(id)) present[id] = true;
            });
        });

        var order = computeDeckOrder(
            entries.map(function (entry) {
                return { id: entry.id, layerIds: entry.layerIds || [entry.id], z: entry.z, seq: entry.seq };
            }),
            present
        );

        /* The terrain layers MapLibre draws itself (js/terrain-gl.js: the
         * native hillshade and colour relief, the raster layers over the
         * tiles the kernels draw) and the live lighting layers
         * (js/map3d-live-lighting.js) take the slot the 2D terrain panes have
         * there: above everything the terrain tools draw (pane z ≤ 400),
         * below historical sheets, markers and labels. They are added once, so
         * from then on this is a fixed part of the wanted order. */
        var native = root.DLTerrainGL && typeof root.DLTerrainGL.deckIds === 'function' ? root.DLTerrainGL.deckIds(map) : null;
        var lighting = liveLighting ? liveLighting.ids().filter(function (id) { return !!map.getLayer(id); }) : [];
        var terrain = (native ? native.below : []).concat(lighting, native ? native.above : []);
        if (terrain.length) {
            var slot = order.length;
            for (var e = 0; e < entries.length; e += 1) {
                if (entries[e].z > 400) {
                    var first = (entries[e].layerIds || [entries[e].id])[0];
                    var found = order.indexOf(first);
                    if (found >= 0) { slot = found; break; }
                }
            }
            order.splice.apply(order, [slot, 0].concat(terrain));
        }

        /* Liberty (the "OpenStreetMap" basemap) around the LiDAR hillshade:
         * its fills and lines under the relief, its labels over it — both
         * above the veil and under every overlay. Without the hillshade the
         * style keeps its own interleaved order, as before. */
        if (liberty3d.on && present[LIDAR_SHADE_LAYER]) {
            var shadeIndex = order.indexOf(LIDAR_SHADE_LAYER);
            if (shadeIndex >= 0) {
                var solids = [];
                var symbols = [];
                liberty3d.layers.forEach(function (id) {
                    var spec = map.getLayer(id);
                    if (!spec) return;
                    (spec.type === 'symbol' ? symbols : solids).push(id);
                });
                order.splice.apply(order, [shadeIndex, 0].concat(solids));
                order.splice.apply(order, [shadeIndex + solids.length + 1, 0].concat(symbols));
            }
        }

        state.deckMoves = restack(order);
        state.deckOrder = order;
        if (root.DetectLabVisualization) root.DetectLabVisualization.style3D(map, entries, p.cfg);
        /* After the 2D side has had its say about the basemap's opacity: this
         * view's own factor goes on top of it, and the LiDAR layer takes the
         * opacity its slider says. */
        applyBasemapAlpha();
        applyLidarPaint();
        /* The focus outline is not a deck entry, so the re-stack above
         * leaves it wherever the layers it was once added over have since
         * been moved to — in practice underneath the opaque background,
         * where the dashed ring that says “your LiDAR disc is here” could
         * never be seen. An annotation belongs on top of the map it
         * annotates. */
        try {
            if (map.getLayer(FOCUS_LINE)) {
                var now = typeof map.getLayersOrder === 'function' ? map.getLayersOrder() : null;
                if (!now || now[now.length - 1] !== FOCUS_LINE) map.moveLayer(FOCUS_LINE);
            }
        } catch (e) { /* ignore */ }
    }

    /* Layers that never load a single tile almost always mean “no CORS”. */
    function watchSourceHealth() {
        state.healthTimers.forEach(function (timer) { root.clearTimeout(timer); });
        state.healthTimers = [];
        if (!map) return;
        var timer = root.setTimeout(function () {
            if (!map || !state.open) return;
            Object.keys(state.status).forEach(function (id) {
                var entry = state.status[id];
                if (!entry || entry.state !== 'on') return;
                if (entry.mode !== 'direct' || entry.kind === 'image-overlay') return;
                if (state.loadedSources[id] || state.loadedSources[id + '-src']) return;
                var host = hostOfUrl(entry.url || (state.rendered[id] && state.rendered[id].url) || '');
                if (!host) {
                    var item = (state.mirror.items || []).filter(function (i) { return 'm3d-2d-' + i.key === id; })[0];
                    if (item && item.template) host = hostOfUrl(item.template) || '';
                }
                if (!host || state.proxyHosts[host]) return;
                entry.mode = 'proxy';
                entry.healed = true;
                console.warn('[Map3D] No direct tile for ' + id + ' — retrying via ' + proxyBase());
                healHost(host, id);
            });
        }, 7000);
        state.healthTimers.push(timer);
    }

    // Layer/provider diagnostics remain available through status()/report().
    // Visible controls stay compact: the reset/north/flat actions.

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function pushError(message) {
        state.errors.push({ message: String(message).slice(0, 200) });
        if (state.errors.length > 40) state.errors.shift();
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  OPEN / CLOSE
     * ═══════════════════════════════════════════════════════════════════════ */

    /**
     * The MapLibre constructor options for this device.
     *
     * `pixelRatio` and `maxCanvasSize` are passed IN, not applied afterwards:
     * MapLibre creates the WebGL context inside the constructor, so anything
     * set later can only resize a context that already had to be allocated at
     * the device's full ratio — which is precisely what iOS Safari refuses.
     *
     * `antialias` lives in `canvasContextAttributes` (v5 ignores a top-level
     * `antialias`, so the old code was silently running without it on desktop
     * and asking for the default on every device).
     */
    function buildMapOptions(cam, profile, safeMode) {
        var cfg = REGISTRY.config();
        var attrs = {};
        for (var key in profile.canvasContextAttributes) {
            if (Object.prototype.hasOwnProperty.call(profile.canvasContextAttributes, key)) {
                attrs[key] = profile.canvasContextAttributes[key];
            }
        }
        var pixelRatio = profile.pixelRatio;
        var maxCanvasSize = profile.maxCanvasSize;
        if (safeMode) {
            attrs.antialias = false;
            attrs.powerPreference = 'low-power';
            attrs.preserveDrawingBuffer = false;
            attrs.failIfMajorPerformanceCaveat = false;
            attrs.depth = true;
            attrs.stencil = false;
            pixelRatio = 1;
            maxCanvasSize = [1024, 1024];
        }
        var options = {
            container: surface,
            style: buildStyle(root.maplibregl || {}, safeMode),
            center: cam.center,
            zoom: cam.zoom,
            bearing: cam.bearing,
            pitch: (CONFIG.camera && CONFIG.camera.pitch) || 60,
            minZoom: (CONFIG.camera && CONFIG.camera.minZoom) || 2,
            maxZoom: (CONFIG.camera && CONFIG.camera.maxZoom) || 20,
            maxPitch: (CONFIG.camera && CONFIG.camera.maxPitch) || 80,
            /* Gesture-only camera: there are no pitch/bearing sliders in the
             * desktop bar any more, so every one of these has to stay on. A
             * right-drag (or Ctrl/⌘+drag) pitches and rotates, a two-finger
             * twist rotates / a two-finger vertical drag pitches on touch,
             * Shift+arrows rotate from the keyboard, and the wheel zooms with
             * pitchWithRotate letting the drag rotate the view while pitched. */
            dragRotate: true,
            pitchWithRotate: true,
            /* Upstream parity (TerrainViewer.tsx): horizon roll stays off —
             * MapLibre rolls the horizon on Ctrl+right-drag, and a rolled
             * pitched/terrain camera is one more broken state to recover
             * from (the compass/reset buttons level it, rollEnabled
             * prevents it). */
            rollEnabled: false,
            touchPitch: true,
            touchZoomRotate: true,
            dragPan: true,
            scrollZoom: true,
            keyboard: true,
            // Avoid MapLibre's default bottom-right attribution placement; the
            // compact source-credit control is added explicitly at bottom-left.
            attributionControl: false,
            maxTileCacheSize: safeMode ? Math.min(32, profile.maxTileCacheSize) : profile.maxTileCacheSize,
            fadeDuration: (cfg.perf && cfg.perf.fadeDuration) || 120,
            canvasContextAttributes: attrs,
            hash: false,
            cooperativeGestures: false
        };
        /* Only set the ones we have a value for: MapLibre has its own defaults
         * (devicePixelRatio and a 4096² ceiling) and `undefined` would override
         * them with nothing. */
        if (pixelRatio) options.pixelRatio = pixelRatio;
        if (maxCanvasSize) options.maxCanvasSize = maxCanvasSize;
        return options;
    }

    /**
     * The entry gate.
     *
     * A LiDAR layer cannot be draped the way the rest of the deck is: a 1 m
     * national hillshade is a pyramid of heavy tiles, and opening 3D over one
     * produced exactly the report this feature exists for — layers that load
     * slowly, look broken, or never appear at all. js/lidar-3d-focus.js installs
     * this gate, and it is what asks the user for a point and a distance,
     * prefetches that disc, and only then lets the viewer open.
     *
     * The gate resolves `false` when the user cancels (3D then simply does not
     * open), and the promise is shared: a second tap on the 3D button while the
     * dialog is up cannot start a second dialog or a second download.
     */
    function runEntryGate() {
        if (state.gateRunning) return state.gateRunning;
        var gate = state.entryGate || function () { return true; };
        state.gateRunning = Promise.resolve()
            .then(function () { return hasPremiumAccess() ? gate() : false; })
            /* Mobile: the 1 km area of the hillshade / relief / lighting rows
             * (js/viz-area-3d.js), asked after the LiDAR dialog so that its
             * disc, when there is one, answers it. */
            .then(function (allowed) {
                return allowed && root.DLVizArea && !state.open ? root.DLVizArea.beforeEnter() : allowed;
            })
            .then(function (allowed) {
                state.gateRunning = null;
                if (!allowed || state.open) return !!state.open;
                return openNow();
            }, function (error) {
                state.gateRunning = null;
                pushError('the LiDAR focus could not be prepared: ' + ((error && error.message) || error));
                console.warn('[Map3D] entry gate failed:', error);
                return fail3D(error);
            });
        return state.gateRunning;
    }

    function setEntryGate(gate) {
        state.entryGate = typeof gate === 'function' ? gate : null;
        return true;
    }

    function open() {
        if (!hasPremiumAccess()) {
            syncPremiumAccess();
            return Promise.resolve(false);
        }
        if (state.open) return Promise.resolve(true);
        if (typeof state.entryGate === 'function' || (root.DLVizArea && root.DLVizArea.needsChoice())) return runEntryGate();
        return openNow();
    }

    /* The surface has just changed from display:none. On mobile, its final
     * dimensions and the GL canvas can settle after the constructor/styledata
     * events. A zoom incidentally resizes/repaints and resyncs the deck; do
     * that ourselves without moving the user's camera. Bound the retries and
     * tie them to this particular opening so a rapid close/reopen is safe. */
    function settleOpeningView(openedMap, generation) {
        function settle() {
            if (!state.open || generation !== openGeneration || map !== openedMap) return;
            try { openedMap.resize(); } catch (e) { /* map may still be settling */ }
            try { if (typeof openedMap.triggerRepaint === 'function') openedMap.triggerRepaint(); } catch (e) { /* ignore */ }
            scheduleSync();
        }
        if (typeof root.requestAnimationFrame === 'function') root.requestAnimationFrame(settle);
        else state.healthTimers.push(root.setTimeout(settle, 0));
        state.healthTimers.push(root.setTimeout(settle, 300));
        state.healthTimers.push(root.setTimeout(settle, 1200));
    }

    function openNow() {
        if (!hasPremiumAccess()) {
            syncPremiumAccess();
            return Promise.resolve(false);
        }
        if (state.open) return Promise.resolve(true);
        if (!wrapper()) {
            console.warn('[Map3D] #detectlab-map is not in the DOM yet');
            return Promise.resolve(false);
        }
        if (state.failed || map) close();
        var generation = ++openGeneration;
        ensureSurface();
        ensureBar();
        ensureToggle();
        document.body.classList.add('is-3d');
        state.open = true;
        state.failed = false;
        refreshToggle();
        /* The refresh action joins the group in 3D, so the group's own box —
         * and with it --m3d-stack-top, which the 3D bar rides on — is
         * remeasured once the class has landed. */
        queueAnchorSync();
        showVeil('busy', t('loading'), t('loadingDetail'), null);

        /* Before spending 1 MB on the SDK: can this browser do WebGL at all?
         * A device that cannot gets an explanation instead of a flash of dark
         * canvas and a silent return to 2D. */
        var probe = webglProbe(true);
        if (!probe.webgl2 && !probe.webgl) {
            return Promise.resolve(reportNoWebgl(probe));
        }

        /* The map is created as soon as the SDK is in — it does NOT wait
         * for the elevation model (terrain-viewer parity: its <Map> mounts
         * at once and applyTerrain sets the terrain when the source shows
         * up). resolveTerrain() runs alongside (its sync part settles the
         * non-LiDAR descriptor the style is built with); when it settles,
         * applyResolvedTerrain() switches the terrain source. A slow or
         * hanging DEM header can therefore no longer pin the loading veil
         * forever — the view opens, flat if need be, and gains its relief
         * when the model answers. */
        return Promise.all([loadMapLibre()]).then(function (loaded) {
            var maplibre = loaded[0];
            // Entitlement may change while the SDK or LiDAR gate is pending.
            if (!hasPremiumAccess()) {
                syncPremiumAccess();
                return false;
            }
            if (!state.open || generation !== openGeneration) return false;
            var terrainPromise = resolveTerrain();
            registerProtocols(maplibre);
            /* The `pmtiles` protocol, once for the whole page (Global Heritage
             * reuses this registration when it is already there). */
            if (root.DetectLabLidar && typeof root.DetectLabLidar.register === 'function') {
                root.DetectLabLidar.register(maplibre);
            }
            var cfg = REGISTRY.config();
            var cam = focusCamera(cameraFrom2D());
            var profile = deviceProfile();

            /* The parked map — close() now always keeps it, terrain-viewer
             * style (one map for the session; destroying canvases is the
             * teardown that stalls with the vector layers on) — is reused
             * with a FRESH style on the same canvas: setStyle re-runs the
             * deck sync and the vector resync, and the handlers the first
             * open registered stay on it. Everything additive below
             * (controls, watchers, handlers) is fresh-only. */
            var reuseMap = !!(map && state.parked);
            if (reuseMap) {
                state.parked = false;
                map.setStyle(buildStyle(maplibre, false));
                map.jumpTo({
                    center: cam.center, zoom: cam.zoom, bearing: cam.bearing,
                    pitch: (CONFIG.camera && CONFIG.camera.pitch) || 60,
                });
                map.resize();
            } else {
                /* One attempt at full quality, one at the minimum a phone will
                 * grant. MapLibre throws SYNCHRONOUSLY from the constructor when
                 * getContext('webgl2') returns null, so this is a plain try/catch
                 * around `new` — no promise, no event, no error dialog by itself. */
                try {
                    map = new maplibre.Map(buildMapOptions(cam, profile, false));
                } catch (firstError) {
                    pushError('first GL context refused: ' + String((firstError && firstError.message) || firstError));
                    state.safeMode = true;
                    state.probe = null;          /* the memoised verdict is now stale */
                    console.warn('[Map3D] WebGL context refused — retrying in safe mode');
                    /* Throws again → falls through to the .catch below, which now
                     * has a real message to show the user. */
                    map = new maplibre.Map(buildMapOptions(cam, profile, true));
                }
            }
            if (!state.open) {                    /* closed while the SDK was loading */
                if (reuseMap) {
                    state.parked = true;         /* back to the parked shelf */
                } else {
                    try { map.remove(); } catch (e) { /* ignore */ }
                    map = null;
                }
                return false;
            }
            /* The camera is moved by gestures only (see MAP3D_GESTURE_CAMERA.md):
             * make sure every rotation/pitch handler is on, whatever the style,
             * the safe-mode retry or a device profile did to it. */
            try { map.touchZoomRotate.enableRotation(); } catch (e) { /* no touch handler */ }
            try { if (map.touchPitch) map.touchPitch.enable(); } catch (e) { /* no touch pitch */ }
            try { if (map.dragRotate) map.dragRotate.enable(); } catch (e) { /* no drag rotate */ }
            try { if (map.dragPan) map.dragPan.enable(); } catch (e) { /* no drag pan */ }
            try { if (map.scrollZoom) map.scrollZoom.enable(); } catch (e) { /* no wheel zoom */ }
            try { if (map.keyboard) map.keyboard.enable(); } catch (e) { /* no keyboard */ }
            // The app's controls and map gestures make MapLibre's +/- and
            // compass redundant. Keep source credits available from a compact
            // info control rather than as a permanent text panel. MapLibre
            // expands compact credits when the first source is discovered, so
            // collapse that initial state once the attribution text is ready.
            if (!reuseMap && maplibre.AttributionControl) {
                map.addControl(new maplibre.AttributionControl({ compact: true }), 'bottom-left');

                var collapseInitialAttribution = function () {
                    var control = surface && surface.querySelector
                        ? surface.querySelector('.maplibregl-ctrl-attrib')
                        : null;
                    var content = control && control.querySelector
                        ? control.querySelector('.maplibregl-ctrl-attrib-inner')
                        : null;
                    if (!control || !content || !String(content.textContent || '').trim()) return;

                    control.classList.remove('maplibregl-compact-show');
                    control.removeAttribute('open');
                    if (typeof map.off === 'function') {
                        map.off('styledata', collapseInitialAttribution);
                        map.off('sourcedata', collapseInitialAttribution);
                        map.off('terrain', collapseInitialAttribution);
                    }
                };

                // Wait for the source metadata if the control was added before
                // MapLibre had any attributions to render.
                if (typeof map.on === 'function') {
                    map.on('styledata', collapseInitialAttribution);
                    map.on('sourcedata', collapseInitialAttribution);
                    map.on('terrain', collapseInitialAttribution);
                }
                collapseInitialAttribution();
            }
            /* No MapLibre TerrainControl here. It was the only widget in the
             * top-right corner (the web layout reserved that row for it, phones
             * hid it), and its single button — the one titled “Disable
             * terrain” — switched off the very thing the 3D view exists for.
             * The deck is draped over the DEM by the style itself
             * (`style.terrain` in buildStyle, with the fixed exaggeration), and
             * a DEM that cannot load already falls back to the flat view with a
             * console warning. Nothing to toggle. */
            if (!reuseMap && maplibre.ScaleControl) {
                map.addControl(new maplibre.ScaleControl({ maxWidth: 80, unit: 'metric' }), 'bottom-left');
            }
            /* The 3D bar and the analysis dock are placed against the controls
             * that exist now: queueAnchorSync runs the measurement on the next
             * frame, once the corner and the bar are laid out. */
            queueAnchorSync();
            /* The pixel ratio is already IN the constructor above; this only
             * covers an SDK that ignores the option, and only when the ratio
             * actually differs — an unconditional setPixelRatio() forces a
             * full resize on every open. */
            if (profile.pixelRatio && typeof map.setPixelRatio === 'function' &&
                typeof map.getPixelRatio === 'function' && map.getPixelRatio() !== profile.pixelRatio) {
                try { map.setPixelRatio(profile.pixelRatio); } catch (e) { /* ignore */ }
            }

            /* iOS drops the GL context when the app is backgrounded or memory
             * runs short; MapLibre then renders a black canvas with no visible
             * reason. Say so, and redraw as soon as it comes back. (Once, on
             * the first open: a parked map keeps its watchers.) */
            if (!reuseMap) {
                watchContextLoss();
                /* Requests killed while the app was in the background are never
                 * re-asked on their own; a resume redraws the deck. */
                watchResume();
            }

            /* The deck is not gated on a single event: 'load' waits for the DEM,
             * so a slow/unreachable elevation model would hide every layer.
             * styledata fires as soon as the style is up, `loaded()` polling
             * covers the rest. */
            var desktopHintShown = false;
            function firstSync() {
                if (!state.open || generation !== openGeneration) return;
                hideVeil();
                if (!desktopHintShown) {
                    desktopHintShown = true;
                    showDesktopHint();
                }
                if (terrainSource().missingKey) {
                    console.warn('[Map3D] Terrain provider needs an API key — running without terrain.');
                }
                refreshBarCopy();
                /* An archive that could not be read: the view is open and flat,
                 * and the reason stays on screen. */
                if (state.lidar && state.lidar.error) reportLidarError(state.lidar.error);
                runSync('initial');
                startPanelWatcher();
                announce3dReady();
            }
            /* Fresh maps get the full wiring. A parked map keeps the first
             * open's handlers (the projection, sourcedata and error ones are
             * generation-free and stay correct); only its inert,
             * generation-bound firstSync triggers are replaced below. */
            if (!reuseMap) {
            /* Generation-checked BEFORE marking done: a stale handler from
             * an earlier open of a parked map must not consume this
             * generation's first sync (it set firstSyncDone, called its own
             * generation's firstSync which returned on the guard, and the
             * loading veil then never lifted on reopen). */
            map.on('styledata', function () { if (!state.firstSyncDone && generation === openGeneration) { state.firstSyncDone = true; firstSync(); } });
            /* The projection is part of the style: put it back after every
             * style reload, whatever reloaded it. */
            map.on('styledata', function () { applyProjection(); });
            map.on('load', firstSync);
            map.on('idle', function () { if (generation === openGeneration) hideVeil(); });
            map.on('idle', settleCameraElevation);
            /* No sync on moveend. The deck mirrors the 2D map, not the 3D
             * camera, so a camera move changes nothing in it — and a sync pass
             * used to re-assert the whole layer order, which made MapLibre drop
             * every draped tile (see restack). */
            map.on('sourcedata', function (event) {
                if (event.sourceId && event.isSourceLoaded) state.loadedSources[event.sourceId] = true;
            });
            map.on('error', function (event) {
                var error = event && event.error;
                var message = String((error && error.message) || error || '');
                if (error && error.lidarTile) {
                    /* A tile the archive does not have is not a failure: the
                     * parent tile stands in, and the count is kept. */
                    if (error.lidarMissingTile) {
                        if (state.lidar) state.lidar.missingTiles = (state.lidar.missingTiles || 0) + 1;
                        return;
                    }
                    reportLidarError(message);
                    return;
                }
                if (/terrain|dem/i.test(message)) {
                    console.warn('[Map3D] Terrain source error: ' + message);
                }
                pushError(message);
            });
            } else {
                /* This generation's firstSync triggers: setStyle's styledata
                 * fires the fresh one; the first open's copies close over
                 * its generation and return early without doing harm — and,
                 * with the generation check before the done-mark, without
                 * consuming this generation's first sync either. */
                map.on('styledata', function () { if (!state.firstSyncDone && generation === openGeneration) { state.firstSyncDone = true; firstSync(); } });
                map.on('load', firstSync);
                map.on('idle', function () { if (generation === openGeneration) hideVeil(); });
            }
            /* The DEM applies whenever it resolves (see above) — guarded
             * to this open generation and this map, like firstSync. */
            if (terrainPromise && typeof terrainPromise.then === 'function') {
                terrainPromise.then(function () {
                    if (state.open && generation === openGeneration &&
                        typeof applyResolvedTerrain === 'function') {
                        applyResolvedTerrain();
                    }
                }, function () { /* resolveTerrain reports its own errors */ });
            }
            settleOpeningView(map, generation);
            /* Safety: whatever happens to the DEM, the layers appear. */
            state.healthTimers.push(root.setTimeout(function () { if (state.open && map && !state.firstSyncDone) firstSync(); }, 2500));
            document.addEventListener('detectlab:langchange', refreshBarCopy);
            return true;
        }).catch(function (error) {
            if (generation !== openGeneration) return false;
            return fail3D(error);
        });
    }

    /**
     * A failure the user has to be able to SEE.
     *
     * `body.is-3d` is deliberately NOT removed here. That class is what makes
     * #map3d-surface display at all (`display:none` without it), and the veil
     * holding this message lives inside the surface — so dropping the class
     * hid the explanation along with the map. That is the whole of the mobile
     * bug as it presented: tap 3D, dark rectangle flashes, straight back to
     * 2D, no reason given anywhere.
     *
     * The surface now stays up with the message and two ways out (retry /
     * back to 2D). state.open goes false so the 2D⇄3D pill reads “3D” again
     * and one more tap retries; close() is what finally removes the class.
     */
    function fail3D(error) {
        hideDesktopHint();
        /* A parked map that failed to come back is destroyed for real: the
         * retry button must get a fresh canvas, not the same failure. */
        if (map && state.parked) {
            try { map.remove(); } catch (e) { /* ignore */ }
            map = null;
            state.parked = false;
        }
        var message = String((error && error.message) || error || 'unknown error');
        state.lastError = message;
        pushError(message);
        console.error('[Map3D] ' + message);
        state.failed = true;
        state.open = false;
        showVeil('error', t('failed'), t('failedDetail') + ' (' + message + ')', t('retry'), t('back'));
        refreshToggle();
        return false;
    }

    /** No WebGL at all — the SDK is never even downloaded. */
    function reportNoWebgl(probe) {
        var detail = t('noWebglDetail') + (probe.error ? ' (' + probe.error + ')' : '');
        state.lastError = probe.error || 'no WebGL';
        state.failed = true;
        /* Same contract as fail3D: the viewer reads as CLOSED, so the next
         * tap on the 3D button retries. Leaving state.open set here made
         * every later open() answer “already open” and do nothing at all —
         * no dialog, no veil, no map. */
        state.open = false;
        showVeil('error', t('noWebgl'), detail, t('retry'), t('back'));
        return false;
    }

    /* iOS/Android reclaim the GPU context on backgrounding or memory pressure.
     * MapLibre's own handling keeps the map object alive but paints nothing,
     * so the veil is the only honest signal there is. */
    function watchContextLoss() {
        var canvas = null;
        try { canvas = map && map.getCanvas ? map.getCanvas() : null; } catch (e) { canvas = null; }
        if (!canvas || !canvas.addEventListener) return;
        canvas.addEventListener('webglcontextlost', function (event) {
            try { if (event && event.preventDefault) event.preventDefault(); } catch (e) { /* ignore */ }
            state.contextLost = true;
            pushError('WebGL context lost');
            showVeil('error', t('contextLost'), t('contextLostDetail'), t('retry'), t('back'));
        }, false);
        canvas.addEventListener('webglcontextrestored', function () {
            state.contextLost = false;
            hideVeil();
            state.firstSyncDone = false;
            scheduleSync();
        }, false);
    }

    /**
     * Coming back from the background (the installed PWA, mostly).
     *
     * A backgrounded phone kills the tile requests that were in flight; the
     * canvas, the style and `state.rendered` all survive, so nothing ever asks
     * for those tiles again — the deck keeps what had arrived, which is
     * frequently the base map alone while the LiDAR source is still “open”.
     * On resume a resize is also due: iOS reports the new
     * viewport a tick after `visibilitychange`, and MapLibre keeps rendering at
     * the old one until it is told.
     *
     * Guarded and idempotent: the listeners are added once, and a resume while
     * the view is closed is a no-op.
     */
    function watchResume() {
        if (state.resumeWatched) return;
        var doc = root.document;
        if (!doc || !doc.addEventListener) return;
        state.resumeWatched = true;
        function resume() {
            if (!state.open || !map) return;
            if (doc.hidden) return;
            try { map.resize(); } catch (e) { /* ignore */ }
            scheduleSync();
        }
        doc.addEventListener('visibilitychange', resume);
        root.addEventListener('pageshow', resume);
    }

    function close() {
        hideDesktopHint();
        ++openGeneration;
        if (!state.open && !map && !state.failed) return false;
        var wasOpen = state.open;   /* a live view closing vs. a pre-open reset */
        state.open = false;
        state.firstSyncDone = false;
        state.failed = false;
        state.safeMode = false;
        state.contextLost = false;
        state.dem = null;
        state.lidar = null;
        state.lidarPaintKey = null;
        state.lidarShape = null;
        state.hillshade = null;
        state.lidarNotice = null;
        hideNotice();
        hideAnimationWindow();
        stopPanelWatcher();
        state.healthTimers.forEach(function (timer) { root.clearTimeout(timer); });
        state.healthTimers = [];
        /* The vector layers come off first, upstream-style (their cleanup):
         * detaching unhooks the styledata resync and removes the landmarks
         * custom layers — the last one disposes the three.js renderer —
         * while the map is still healthy.
         * Then the map is PARKED, always — never removed. This is
         * terrain-viewer's lifecycle verbatim: one map per view for the
         * whole session, layers mount/unmount, the map itself is never
         * destroyed. The destroy/recreate cycle this view used to run on
         * every close (canvas teardown, a fresh GL context, fresh PMTiles
         * protocol state, fresh terrain render-to-texture) is what the
         * freezing sessions had in common once the landmarks renderer —
         * or VIDA / Liberty roads+labels — had drawn on the canvas;
         * parking only the three.js maps (the previous fix) still left
         * every other close on the destroy path. The parked map hides
         * with the surface (display:none without body.is-3d) and is
         * reused with a fresh style on the next open; only fail3D()
         * destroys one, so a retry gets a fresh canvas. */
        try {
            var vb = root.DetectLabVectorBasemap;
            if (vb && typeof vb.detach3D === 'function' && map) {
                vb.detach3D(map);
            }
        } catch (e) { /* the map is parked anyway */ }
        clearLighting();
        if (map) {
            /* The camera goes back to the 2D map only when a live view
             * actually closes. openNow() calls close() again before
             * reusing the parked map: handing the parked camera back
             * then would snap the user's current 2D pan back to wherever
             * the last 3D session left off. */
            if (wasOpen) cameraTo2D();
            state.parked = true;
        }
        resetLiberty3D();
        state.loadedSources = {};
        state.status = {};
        state.rendered = {};
        state.bound = {};
        state.images = {};
        state.pendingImages = {};
        state.sourceData = {};
        state.sourceTiles = {};
        state.blendCache = {};
        state.blendWarned = false;
        clearRenderCache();
        state.cappedSeen = {};
        popup = null;
        hideVeil();
        document.body.classList.remove('is-3d');
        refreshToggle();
        /* Back in 2D: the refresh action leaves the group and the Leaflet
         * corner is visible again, so the anchor is remeasured. */
        queueAnchorSync();
        /* The prepared LiDAR Settings area does not survive the hand-off.
         * Its decoded tile cache (tens of MB) plus a deck that has just
         * released its WebGL memory is what crashed the installed PWA on the
         * way back to the map, so the effect is reset rather than hidden:
         * js/lidar-photo-filter.js and js/rvt-panel.js listen for this and put
         * the area, its adjustments and their panels back to normal. Only a
         * live close announces: the pre-open reset of an already-parked map
         * must not fire it again. */
        if (wasOpen) announce3dClosed();
        return true;
    }

    /** Best-effort notice that the 3D view closed (see close()). */
    function announce3dClosed() {
        announce('detectlab:3d-closed');
    }

    /** Best-effort notice that the deck is up and can take live layers. */
    function announce3dReady() {
        announce('detectlab:3d-ready');
    }

    function announce(name) {
        try {
            var Ctor = root.CustomEvent || (typeof CustomEvent === 'function' ? CustomEvent : null);
            if (!Ctor || typeof root.dispatchEvent !== 'function') return;
            root.dispatchEvent(new Ctor(name, { detail: {} }));
        } catch (e) { /* a missing CustomEvent never blocks the 2D map */ }
    }

    function toggle() {
        return state.open ? close() : open();
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  WATCHERS — the 2D map and the 2D panel are the single source of truth
     * ═══════════════════════════════════════════════════════════════════════ */
    function onPanelEvent(event) {
        if (!state.open) return;
        var target = event.target;
        if (!target || !target.tagName) return;
        var tag = String(target.tagName).toLowerCase();
        if (tag !== 'input' && tag !== 'select' && tag !== 'button') return;
        scheduleSync();
    }

    function scheduleSync() {
        if (!state.open) return;
        if (state.syncTimer) root.clearTimeout(state.syncTimer);
        state.syncTimer = root.setTimeout(function () {
            state.syncTimer = null;
            runSync('scheduled');
        }, 120);
    }

    function attachLeafletWatchers() {
        var lmap = leafletMap();
        if (!lmap || state.leafletWatched === lmap) return;
        if (state.leafletWatched && state.leafletWatched.off) {
            try {
                state.leafletWatched.off('layeradd', scheduleSync);
                state.leafletWatched.off('layerremove', scheduleSync);
                state.leafletWatched.off('moveend', scheduleSync);
            } catch (e) { /* ignore */ }
        }
        state.leafletWatched = lmap;
        try {
            lmap.on('layeradd', scheduleSync);
            lmap.on('layerremove', scheduleSync);
            lmap.on('moveend', scheduleSync);
            lmap.on('zoomend', scheduleSync);
        } catch (e) { /* ignore */ }
    }

    function startPanelWatcher() {
        document.addEventListener('change', onPanelEvent, true);
        document.addEventListener('input', onPanelEvent, true);
        document.addEventListener('click', onPanelEvent, true);
        attachLeafletWatchers();
        if (state.pollTimer) root.clearInterval(state.pollTimer);
        state.pollTimer = root.setInterval(function () {
            if (!state.open) return;
            attachLeafletWatchers();
            var result = MIRROR.collect(leafletMap() || {});
            var signature = result.signature;
            /* The basemap choice must invalidate the deck even if the hidden
             * Leaflet snapshot has not changed (the same sheet picked again, a
             * historical date, the vector Liberty the mirror does not carry). */
            var basemap = basemapKey();
            if (basemap !== null) signature += '|basemap:' + basemap + ':' + basemapRevision();
            /* A historical map moved in 2D (js/hist-shift.js): the offset is in
             * the tile template and in the image corners, so the deck has to be
             * re-laid. The event below does this at once; the signature makes
             * the 1.5 s poll a second, independent net. */
            if (typeof MIRROR.historyShiftSignature === 'function') {
                signature += '|hs:' + MIRROR.historyShiftSignature();
            }
            if (signature !== state.signature) {
                /* Commit the signature only after a pass that really ran: a
                 * failed pass must stay “pending” so the next tick retries,
                 * instead of freezing the deck on the old plan forever. */
                if (runSync('poll')) state.signature = signature;
            }
        }, 1500);
    }

    function stopPanelWatcher() {
        document.removeEventListener('change', onPanelEvent, true);
        document.removeEventListener('input', onPanelEvent, true);
        document.removeEventListener('click', onPanelEvent, true);
        if (state.pollTimer) {
            root.clearInterval(state.pollTimer);
            state.pollTimer = null;
        }
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  PUBLIC API
     * ═══════════════════════════════════════════════════════════════════════ */
    /* ═══════════════════════════════════════════════════════════════════════
     *  TERRAIN EXAGGERATION
     * -----------------------------------------------------------------------
     *  Every map.setTerrain() builds a NEW Terrain object and a NEW
     *  RenderToTexture (MapLibre 5: `this.terrain = new Terrain(...);
     *  this.painter.renderToTexture = new RenderToTexture(...)`) and frees
     *  neither of the previous pair. A slider drag fires `input` once per
     *  pixel, so dragging it allocated a render target per pixel and ran the
     *  device out of GPU memory — on a phone that kills the tab, reported as
     *  “modifying the terrain exaggeration crashes the app”.
     *
     *  So the value is applied once per frame at most, never re-applied when
     *  it has not moved, and never asked for on a style that has no DEM source
     *  (a mobile profile with no terrain tiles has none, and setTerrain then
     *  throws “cannot load terrain, because there exists no source with ID”).
     * ═══════════════════════════════════════════════════════════════════════ */
    var exagApply = null;

    /* ═══════════════════════════════════════════════════════════════════════
     *  CAMERA HEIGHT — handed over once, then settled on idle
     * ═══════════════════════════════════════════════════════════════════════
     * With `centerClampedToGround` (MapLibre's default) the height of the
     * camera's target is re-read from the DEM as tiles arrive: every finer
     * tile that lands during a zoom moves the target up or down a little, and
     * with it the whole view — the bob and climb Iconem's terrain-viewer turned
     * off (TerrainViewer.tsx: “Live ground-clamping … re-solves the camera's
     * height from the DEM on EVERY rendered frame”). So the clamp is handed
     * off at the first idle where it has written the real ground height, and
     * from then on the height is re-anchored only when it is stale: on idle,
     * with a 1 m epsilon so it converges (their ELEVATION_SETTLE_EPSILON_M).
     *
     * The re-anchor keeps the camera where it is and re-derives the target on
     * the ground under the screen centre — MapLibre's own gesture-end path, an
     * elevation-frozen ease of zero duration with the clamp on for that one
     * call — so the picture does not lurch the way a plain elevation change
     * would. It never calls setTerrain(), which would rebuild the Terrain and
     * RenderToTexture pair and throw every render target away. */
    var ELEVATION_SETTLE_EPSILON_M = 1;

    function settleCameraElevation() {
        if (!map || !state.open || state.cameraHold) return;
        if (typeof map.getTerrain !== 'function' || !map.getTerrain()) return;
        if (typeof map.getCenterClampedToGround !== 'function' ||
            typeof map.setCenterClampedToGround !== 'function' ||
            typeof map.queryTerrainElevation !== 'function' ||
            typeof map.getCenterElevation !== 'function') return;
        if (typeof map.isMoving === 'function' && map.isMoving()) return;
        var ground;
        try { ground = map.queryTerrainElevation(map.getCenter()); } catch (e) { return; }
        if (ground == null || !isFinite(ground)) return;
        var current = map.getCenterElevation();
        if (!isFinite(current)) return;
        if (map.getCenterClampedToGround()) {
            /* Hand off only once the clamp has written a real height: the
             * first idle can land before it does, and re-anchoring from 0
             * would solve a different view than the one that was asked for. */
            if (Math.abs(ground - current) < ELEVATION_SETTLE_EPSILON_M) {
                try { map.setCenterClampedToGround(false); } catch (e) { /* keep the clamp */ }
            }
            return;
        }
        if (Math.abs(ground - current) < ELEVATION_SETTLE_EPSILON_M) return;
        try {
            map.setCenterClampedToGround(true);
            map.easeTo({ duration: 0, freezeElevation: true });
        } catch (e) {
            /* Nothing to re-anchor with: the height stays as it is. */
        } finally {
            try { map.setCenterClampedToGround(false); } catch (e2) { /* ignore */ }
        }
    }

    function applyExaggeration() {
        exagApply = null;
        if (!map) return;
        var ts = terrainSource();
        if (!ts || !ts.id) return;
        var present = false;
        try {
            present = typeof map.getSource === 'function' ? !!map.getSource(ts.id) : false;
        } catch (e) { present = false; }
        if (!present) return;                     /* no DEM in this style: nothing to exaggerate */
        try {
            /* Already that terrain: setTerrain() is skipped. MapLibre builds a
             * NEW Terrain and a NEW render-to-texture on every call (and drops
             * every draped tile), so it is only called when the source or the
             * exaggeration really differs from what the map already has. */
            var current = typeof map.getTerrain === 'function' ? map.getTerrain() : null;
            if (current && current.source === ts.id && current.exaggeration === state.exaggeration) return;
            map.setTerrain({ source: ts.id, exaggeration: state.exaggeration });
        } catch (e) { /* style not loaded yet */ }
    }

    function scheduleExaggeration() {
        if (exagApply) return;                    /* a frame is already booked */
        var run = function () { applyExaggeration(); };
        if (typeof root.requestAnimationFrame === 'function') {
            exagApply = root.requestAnimationFrame(function () { exagApply = null; run(); });
        } else {
            exagApply = setTimeout(function () { exagApply = null; run(); }, 60);
        }
    }

    function setExaggeration(value) {
        var min = CONFIG.terrain.minExaggeration || 0.5;
        var max = CONFIG.terrain.maxExaggeration || 4;
        var v = Math.max(min, Math.min(max, Number(value) || min));
        var same = state.exaggeration === v;
        state.exaggeration = v;
        if (same) return v;                       /* nothing changed: no setTerrain */
        scheduleExaggeration();
        return v;
    }

    /* ═══════════════════════════════════════════════════════════════════════
     *  LIVE LIGHTING — Matcap / Phong / terrain shadows as GL layers
     * -----------------------------------------------------------------------
     *  js/visualization-modes.js asks for a lighting snapshot; the three
     *  effects are custom layers on the terrain map (js/map3d-live-lighting.js)
     *  that read the DEM tiles themselves and shade per fragment. A parameter
     *  change is a uniform write and a repaint; a camera move changes nothing
     *  in the layer list. That is what replaced the canvas overlays mirrored
     *  into 3D, which were rebuilt on every rotate / pitch and re-stacked the
     *  whole deck with them.
     * ═══════════════════════════════════════════════════════════════════════ */
    var liveLighting = null;
    var liveLightingFailed = false;

    /** The DEM the live layers read: the provider the terrain itself uses. */
    function liveDem() {
        var ts = terrainSource();
        /* The layers decode Terrarium / Mapbox Terrain-RGB images; a LERC or
         * protocol-backed DEM has no image tiles for them to read. */
        var usable = !!ts && !!ts.tiles && !!ts.tiles.length && !ts.missingKey &&
            (ts.encoding === 'terrarium' || ts.encoding === 'mapbox');
        if (!usable) {
            /* The terrain's DEM is the LiDAR archive and it could not be
             * read (its descriptor carries no tiles): the lighting layers
             * read the registry DEM instead of failing the row outright.
             * They fetch their own tiles, so they can shade the relief
             * even while the draped terrain itself stays flat. */
            var fb = REGISTRY.terrainSource();
            if (!fb || !fb.tiles || !fb.tiles.length || fb.missingKey ||
                (fb.encoding !== 'terrarium' && fb.encoding !== 'mapbox')) return null;
            return {
                template: fb.tiles[0],
                encoding: fb.encoding,
                tileSize: fb.tileSize || 256,
                minzoom: fb.minzoom || 0,
                maxzoom: fb.maxzoom
            };
        }
        var dem = {
            template: ts.tiles[0],
            encoding: ts.encoding,
            tileSize: ts.tileSize || 256,
            minzoom: ts.minzoom || 0,
            maxzoom: ts.maxzoom
        };
        /* The LiDAR archive: its tiles come from the one shared PMTiles
         * instance, through a loader instead of an HTTP template. */
        var lidar = root.DetectLabLidar;
        if (ts.provider === 'lidar-pmtiles' && lidar && typeof lidar.decodeTile === 'function') {
            dem.load = lidar.decodeTile;
        }
        return dem;
    }

    /**
     * Apply a lighting snapshot (js/visualization-modes.js → lighting3D()).
     * Returns false only when the layers should exist and could not be drawn;
     * a view that is still opening is not a failure.
     */
    function applyLighting(snapshot) {
        if (!map || !state.open) return true;
        var api = root.DetectLabLiveLighting;
        if (!api || typeof api.create !== 'function') return false;
        /* The row off always works — and clears a failure latched earlier,
         * so turning it on again really does retry (the row's message says
         * exactly that) instead of reporting the same failure for ever. */
        var on = !!snapshot && !!snapshot.enabled && Number(snapshot.master == null ? 1 : snapshot.master) > 0;
        if (!on) {
            liveLightingFailed = false;
            if (liveLighting) {
                try { liveLighting.apply(snapshot); } catch (e) { pushError('live lighting: ' + String((e && e.message) || e)); }
            }
            return true;
        }
        if (liveLightingFailed) return false;
        var fresh = false;
        if (!liveLighting) {
            var dem = liveDem();
            /* No DEM yet is not a failure to latch: the archive header may
             * still be on its way, and the next pass tries again. */
            if (!dem) return false;
            try {
                liveLighting = api.create(MAPLIBRE || root.maplibregl, map, {
                    dem: dem,
                    imagesBase: 'images/terrain/',
                    maxTextures: isMobile() ? 32 : 96,
                    maxTiles: isMobile() ? 24 : 48,
                    farField: !isMobile(),
                    /* What the layers hold decoded is bounded in bytes — a
                     * 512 px LiDAR tile is 1.3 MB, and an unbounded cache is
                     * what a phone cannot take. */
                    decodedBytes: (isMobile() ? 32 : 64) * 1024 * 1024,
                    /* This GPU cannot run the effect: its layer is gone, the
                     * reason is kept, and the deck is stacked again without it. */
                    onUnsupported: function (name, reason) {
                        pushError('live lighting (' + name + '): ' + reason);
                        scheduleSync();
                    },
                    /* A layer mounted, a layer removed (its effect was switched
                     * off), a layer a style reload dropped and that was put
                     * back: the deck is stacked again. */
                    onChange: function () { scheduleSync(); }
                });
                fresh = true;
            } catch (e) {
                liveLightingFailed = true;
                pushError('live lighting: ' + String((e && e.message) || e));
                return false;
            }
        }
        try {
            liveLighting.apply(snapshot);
        } catch (e) {
            pushError('live lighting: ' + String((e && e.message) || e));
            return false;
        }
        /* The layers are added on top of the style; one pass puts them in
         * their slot of the deck, and nothing else moves (see restack). */
        if (fresh) runSync('lighting');
        return true;
    }

    function clearLighting() {
        if (liveLighting) {
            try { liveLighting.dispose(); } catch (e) { /* the map is going away */ }
            liveLighting = null;
        }
        liveLightingFailed = false;
    }

    function status() {
        return {
            open: state.open,
            exaggeration: state.exaggeration,
            lighting: liveLighting ? liveLighting.stats() : null,
            deckMoves: state.deckMoves || 0,
            /* Mobile diagnostics — what the device was asked for and whether
             * it had to fall back. Surfaced by /api/map3d/status and quoted by
             * the support report. */
            mobile: isMobile(),
            deviceProfile: deviceProfile(),
            safeMode: !!state.safeMode,
            failed: !!state.failed,
            contextLost: !!state.contextLost,
            lastError: state.lastError || '',
            webgl: webglProbe(),
            camera: map ? {
                center: [map.getCenter().lng, map.getCenter().lat],
                zoom: map.getZoom(),
                bearing: bearingFlip(map.getBearing()),
                pitch: map.getPitch(),
                /* false once the view has handed the camera height over to the
                 * idle settle (see settleCameraElevation). */
                clampedToGround: typeof map.getCenterClampedToGround === 'function'
                    ? !!map.getCenterClampedToGround() : null,
                elevation: typeof map.getCenterElevation === 'function' ? map.getCenterElevation() : null
            } : null,
            /* Finished tiles of the canvas layers, kept for the next request. */
            renderCache: {
                entries: state.renderCache.entries.size,
                bytes: state.renderCache.bytes,
                hits: state.renderCache.hits,
                misses: state.renderCache.misses
            },
            terrain: terrainSource(),
            /* The projection is fixed Mercator (no globe in 3D — see the
             * state note); reported for diagnostics. */
            globe: {
                on: false,
                projection: map && typeof map.getProjection === 'function' ? ((map.getProjection() || {}).type || null) : 'mercator'
            },
            basemapAlpha: state.basemapAlpha,
            lidarArchive: (function () {
                var lidar = root.DetectLabLidar;
                var info = lidar && typeof lidar.status === 'function' ? lidar.status() : { configured: false };
                return {
                    configured: !!info.configured,
                    ready: !!(state.lidar && state.lidar.ready),
                    error: (state.lidar && state.lidar.error) || info.error || null,
                    header: info.header || null,
                    on: state.lidarOn,
                    opacity: state.lidarAlpha,
                    /* true while the Hillshade row's own settings paint it */
                    row: !!state.hillshade,
                    layer: !!(map && map.getLayer(LIDAR_SHADE_LAYER)),
                    terrain: !!(map && map.getTerrain && map.getTerrain()),
                    missingTiles: (state.lidar && state.lidar.missingTiles) || 0,
                    attributionEntries: info.attributionEntries || 0
                };
            })(),
            engine: state.engine,
            proxyHosts: Object.keys(state.proxyHosts),
            directHosts: Object.keys(state.directHosts),
            deckOrder: state.deckOrder || [],
            mirrored: state.mirror.items.map(function (item) {
                return { id: 'm3d-2d-' + item.key, kind: item.kind, z: item.z, opacity: item.opacity,
                    label: item.label, blend: item.blend || null, features: item.count || null, live: !!item.layer };
            }),
            /* Blended (CSS-emulated) tiles repainted this session — a support
             * report should show the LiDAR hillshades actually being served. */
            retintedTiles: state.retintedTiles,
            /* Historical maps moved in 2D: tiles composed for their offset, and
             * the offsets themselves, so a support report can answer “is 3D
             * really drawing the position the user aligned?”. */
            shiftedTiles: state.shiftedTiles,
            historyShift: (function () {
                /* The 2D module owns the offsets: report them as they are, then
                 * everything the deck draws is at one of these positions. */
                var api = root.DetectLabHistShift;
                if (api && typeof api.offsets === 'function') {
                    try { return api.offsets() || {}; } catch (e) { /* fall through */ }
                }
                var out = {};
                state.mirror.items.forEach(function (item) {
                    if (!item.pane) return;
                    var o = shiftOfItem(item);
                    if (hasShiftOf(o)) out[item.pane] = { x: o.x, y: o.y };
                });
                return out;
            })(),
            /* The LiDAR focus: which single layer may be draped, over which
             * disc, how many tiles of it are already in memory, and what the
             * one-layer rule had to leave out. */
            lidar: {
                focus: state.focus ? {
                    key: state.focus.key || null,
                    lidarKey: state.focus.lidarKey || null,
                    defId: state.focus.defId || null,
                    label: state.focus.label || '',
                    /* 'disc' (1 km prepared area) or 'full' (the layer loads
                     * entirely, every zoom, no prepared area). */
                    scope: focusScope() || null,
                    layers: focusLayers().map(function (layer) {
                        return {
                            key: layer.key || null,
                            lidarKey: layer.lidarKey || null,
                            defId: layer.defId || null,
                            label: layer.label || '',
                            zoomTo: layer.plan && layer.plan.zoomTo != null ? layer.plan.zoomTo : null
                        };
                    }),
                    lat: state.focus.mask ? state.focus.mask.lat : state.focus.lat,
                    lng: state.focus.mask ? state.focus.mask.lng : state.focus.lng,
                    radiusKm: state.focus.mask ? state.focus.mask.radiusKm : state.focus.radiusKm,
                    bounds: state.focus.bounds || null,
                    at: state.focus.at || null
                } : null,
                off: !!state.lidarOff,
                drawn: state.status && Object.keys(state.status).reduce(function (list, id) {
                    var entry = state.status[id];
                    if (entry && entry.focused) {
                        list.push({ id: id, label: entry.label || id, key: entry.lidarKey || null });
                    }
                    return list;
                }, []),
                notes: (state.lidarNotes || []).slice(),
                primed: {
                    entries: state.primedOrder.length,
                    bytes: state.primedBytes,
                    hits: state.primedHits,
                    budget: primeBudget()
                }
            },
            capped: state.mirror.capped || [],
            unsupported3d: state.mirror.unsupported,
            layers: REGISTRY.ordered().map(function (def) {
                var entry = state.status[def.id] || null;
                var status3d = {
                    id: def.id,
                    title: (def.title && (def.title.en || def.title.ro)) || def.id,
                    group: def.group,
                    kind: def.kind,
                    crs: def.crs || 'EPSG:3857',
                    reproject: !!def.reproject,
                    proxy: def.proxy || 'auto',
                    cors: def.cors || 'unknown',
                    active2d: REGISTRY.is2dActive(def),
                    active3d: !!entry && entry.state === 'on',
                    mode: entry ? entry.mode : null,
                    reason: entry ? (entry.reason || null) : null,
                    mirrored: !!(entry && entry.mirrored),
                    notes: def.notes || ''
                };
                if (def.runtimeOverlays) {
                    status3d.kind = 'image-overlay (runtime)';
                    status3d.active3d = (state.mirror.items || []).some(function (i) { return i.kind === 'image'; });
                }
                return status3d;
            }),
            dynamic: Object.keys(state.status).filter(function (id) {
                return id.indexOf('m3d-corona-') === 0 || id.indexOf('m3d-overlay-') === 0;
            }),
            errors: state.errors.slice(-8)
        };
    }

    function report() {
        var data = status();
        var rows = data.mirrored.map(function (layer) {
            var status3d = state.status[layer.id] || {};
            return {
                drawn: layer.id,
                kind: layer.kind,
                z: layer.z,
                opacity: layer.opacity,
                mode: status3d.mode || '',
                label: layer.label || ''
            };
        });
        try {
            if (console.table) console.table(rows);
            else console.log(rows);
        } catch (e) { console.log(rows); }
        return data;
    }

    if (typeof root.addEventListener === 'function') {
        var photoRefreshTimer;
        root.addEventListener('dl:photo-filter', function (event) {
            var text = event && event.detail && event.detail.status || '';
            if (!state.open || !state.focus || !/^(Photo effect:|Photo effect ready:|Image effect off)/.test(text)) return;
            root.clearTimeout(photoRefreshTimer);
            photoRefreshTimer = root.setTimeout(function () { refreshFocusedSource(); syncLayers(); }, 100);
        });
    }

    var api = {
        VERSION: REGISTRY.VERSION,
        open: open,
        close: close,
        toggle: toggle,
        isOpen: function () { return state.open; },
        getMap: function () { return map; },
        getEngine: function () { return state.engine; },
        getSyncCount: function () { return state.syncCount; },
        /* true while a keyframe flight owns the camera height (js/tools-animation.js). */
        setCameraHold: function (on) { state.cameraHold = !!on; },
        syncLayers: syncLayers,
        /* Live GL lighting (js/map3d-live-lighting.js), driven by
         * js/visualization-modes.js. */
        applyLighting: applyLighting,
        /* The Hillshade row's settings for the LiDAR relief (js/terrain-gl.js). */
        applyHillshade: applyHillshade,
        refreshTiles: refreshTiles,
        setExaggeration: setExaggeration,
        getExaggeration: function () { return state.exaggeration; },
        /* The globe ⇄ flat toggle, the LiDAR hillshade's opacity and the
         * basemap's own opacity. All three are this view's alone. */
        setGlobe: setGlobe,
        getGlobe: function () { return false; },
        setLidarOpacity: setLidarOpacity,
        getLidarOpacity: function () { return state.lidarAlpha; },
        setBasemapOpacity: setBasemapOpacity,
        getBasemapOpacity: function () { return state.basemapAlpha; },
        setPitch: function (v) { if (map) map.setPitch(Number(v) || 0); },
        /* Public bearing is the 2D (Leaflet) convention, like status().camera. */
        setBearing: function (v) { if (map) map.setBearing(bearingFlip(v)); },
        resetView: function () { resetView(true); },
        status: status,
        report: report,
        registry: REGISTRY,
        mirror: MIRROR,
        /* The vendored MapLibre SDK, one download for everyone: the hidden
         * map that draws the Liberty basemap in 2D (js/basemap-sources.js)
         * asks for it through here instead of adding a second script tag. */
        loadMapLibre: loadMapLibre,
        /* kept for the automated tests: build the style / options without a GPU */
        _buildStyle: function () { return buildStyle(root.maplibregl || {}); },
        _resolveTerrain: function () { return resolveTerrain(); },
        _lidarPaint: lidarHillshadePaint,
        _applyProjection: applyProjection,
        _applyBasemapAlpha: applyBasemapAlpha,
        _reportLidarError: reportLidarError,
        _mapOptions: function (safeMode) {
            return buildMapOptions(cameraFrom2D(), deviceProfile(), !!safeMode);
        },
        _webglProbe: webglProbe,
        _deviceProfile: deviceProfile,
        getLastError: function () { return state.lastError || ''; },
        _deckOrder: computeDeckOrder,
        _restack: function (order, toTop) { return restack(order, toTop); },
        _mirror: function () { collectMirror(); return state.mirror; },
        _planTileRefresh: planTileRefresh,
        _fetchTile: fetchTile,
        /* CSS-blend emulation (see blendedTile) and the upload cache: exposed so
         * the suite can prove a blended tile is really repainted, and cached,
         * without a GPU. */
        _blendedTile: blendedTile,
        _setSourceData: setSourceData,
        _setSourceTiles: setSourceTiles,
        /* ── the LiDAR focus (js/lidar-3d-focus.js drives all of this) ────
         * setEntryGate() installs the “ask first” hook that open() consults;
         * prefetchTiles() downloads + finishes a prepared disc; setLidarFocus()
         * is the decision itself, and applies to a running 3D view live. */
        setEntryGate: setEntryGate,
        hasEntryGate: function () { return typeof state.entryGate === 'function'; },
        openWithoutGate: openNow,
        prefetchTiles: prefetchTiles,
        setLidarFocus: setLidarFocus,
        clearLidarFocus: clearLidarFocus,
        getLidarFocus: currentFocus,
        focusFitZoom: function () { return focusFitZoom(state.focus); },
        clearPrimed: clearPrimed,
        primedBytes: function () { return state.primedBytes; },
        /* “Is this tile already prepared for this layer?” — the focus dialog
         * asks before it promises a download. */
        isPrepared: function (url, layerKey) {
            if (!url || !state.primedOut[url]) return false;
            if (layerKey && state.primedLayer[url] && state.primedLayer[url] !== layerKey) return false;
            return true;
        },
        /* The bytes this tile will actually be draped as, or null. “Prepared”
         * alone is not an answer: a tile can be in the cache as the transparent
         * 1×1 placeholder the disc clip writes for a tile outside the disc, and
         * a dialog that counted those as ready used to promise a download it
         * could not deliver. */
        preparedTile: function (url, layerKey) {
            if (!url || !state.primedOut[url]) return null;
            if (layerKey && state.primedLayer[url] && state.primedLayer[url] !== layerKey) return null;
            return state.primedOut[url].data || null;
        },
        _focusSig: function (key) { return focusSigFor(key); },
        _focusLayers: focusLayers,
        _focusScope: focusScope,
        _planForLayer: planForLayer,
        /**
         * Are any of the focus's layers still switched on on the 2D map?
         *
         * js/map-app.js consults this when a LiDAR layer is toggled, so that
         * turning off ONE of the layers a 3D view was prepared for does not
         * throw the whole decision away — the 3D view simply stops drawing
         * that one. A focus whose every layer is gone is stale and cleared.
         */
        lidarFocusCovers: function (entries) {
            if (!state.focus) return false;
            var list = entries || [];
            if (!list.length) return false;
            return focusLayers().some(function (layer) {
                return list.some(function (ent) {
                    if (!ent) return false;
                    if (layer.key && (ent.key === layer.key || ent.lidarKey === layer.key)) return true;
                    if (layer.lidarKey && (ent.lidarKey === layer.lidarKey || ent.key === layer.lidarKey)) return true;
                    if (layer.defId && (ent.defId === layer.defId || ent.lidarKey === 'def:' + layer.defId)) return true;
                    if (layer.lidarKey && ent.defId && layer.lidarKey === 'def:' + ent.defId) return true;
                    return false;
                });
            });
        },
        /* The dl2d:// / dl3d:// protocol handlers, registered without a map:
         * the suite drives them exactly as MapLibre would, so “prepared in
         * the dialog” and “served in 3D” cannot drift apart unnoticed. */
        _registerProtocols: registerProtocols,
        _pipelineSig: function (key, url) { return pipelineSigFor(key, url); },
        /* The historical-map offset (js/hist-shift.js): what applies to a
         * mirrored item, the tiles one shifted tile is composed of, and the
         * composed tile itself. Exposed so the suite can prove that a sheet
         * aligned in 2D lands on the same spot in 3D. */
        _shiftOf: shiftOfItem,
        _rasterTilesFor: rasterTilesFor,
        _shiftMosaic: function (item, z, x, y) {
            var shift = shiftOfItem(item);
            var size = tileSizeOf(item && item.layer, item && item.tileSize);
            return MIRROR.shiftMosaic(MIRROR.shiftPixels(shift, z, size), z, x, y, size);
        },
        _shiftedTile: shiftedTile,
        _tileSizeOf: tileSizeOf,
        _clipFocusedTile: clipFocusedTile,
        _focusExcludesTile: focusExcludesTile,
        _lidarFilter: lidarFilter,
        _focusCamera: focusCamera,
        /* The switch's measured slot in the bottom-left control column, right
         * above Leaflet's own corner. Exposed so the layout tests can drive
         * the same arithmetic the browser does, and so a support session can
         * read what was actually measured instead of guessing from the
         * stylesheet's fallbacks. */
        _syncToggleAnchor: syncToggleAnchor,
        _syncAnalysisDock: syncAnalysisDock,
        _toggleAnchor: function () {
            var host = wrapper();
            if (!host || !host.style || typeof host.style.getPropertyValue !== 'function') return null;
            var read = function (name) {
                var value = host.style.getPropertyValue(name);
                return value ? parseFloat(value) : null;
            };
            return {
                bottom: read('--m3d-anchor-bottom'),
                left: read('--m3d-anchor-left'),
                stackTop: read('--m3d-stack-top'),
                gap: ANCHOR_GAP
            };
        }
    };

    root.DetectLabMap3D = api;

    // Auth resolves after this module on some installs. Keep both the button
    // and an already-open viewer in sync on login/logout, renewal and resume.
    // The small idle poll also notices expiry without an authchange event.
    if (typeof root.addEventListener === 'function') {
        root.addEventListener('detectlab:authchange', syncPremiumAccess);
        root.addEventListener('pageshow', syncPremiumAccess);
        /* “Move the historical map” happened in 2D: the sheet has to move in 3D
         * too. The offset is already in the tile template / image corners, so
         * one sync pass re-lays the deck on the position the user aligned. */
        root.addEventListener('detectlab:histshiftchange', function (event) {
            if (state.shiftCache) state.shiftCache = {};   /* the pixels moved */
            if (!state.open) return;                       /* opened later: read on boot */
            scheduleSync();
        });
    }
    document.addEventListener('visibilitychange', function () {
        if (!document.hidden) syncPremiumAccess();
    });
    if (root._authReadyPromise && typeof root._authReadyPromise.then === 'function') {
        root._authReadyPromise.then(syncPremiumAccess, syncPremiumAccess);
    }
    root.setInterval(syncPremiumAccess, 30000);

    /* ── boot: only active Premium members see the 3D button ──────────────── */
    function boot() {
        if (!wrapper()) return;
        ensureToggle();
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
    /* map-app.js builds the map inside an async IIFE; retry briefly. */
    var attempts = 0;
    var bootTimer = root.setInterval(function () {
        attempts += 1;
        if (toggleBtn || attempts > 40) { root.clearInterval(bootTimer); return; }
        boot();
    }, 250);
}(window, document));
