/* ==========================================================================
 * DetectLab Tools — the Elevation Picker fold of the terrain sheet.
 *
 * The engines are js/tools-elevation.js (reading the DEM, the metrics, the
 * profile, the line of sight, the slope bands, the Plane Slicer),
 * js/tools-routing.js (BRouter / Valhalla) and js/tools-map.js (the pins, the
 * line and the slicer on the map on screen); this file is the controls.
 *
 * Ported from Iconem's terrain-viewer (MIT — js/vendor/terrain-viewer-LICENSE.txt):
 * components/TerrainControlPanel/ElevationPickerSection.tsx,
 * point-metrics-table.tsx and plane-slicer-fields.tsx.
 * ========================================================================== */
window.initToolsElevation = function (section, ctx) {
    'use strict';
    const UI = window.DetectLabToolsUI;
    const E = window.DetectLabToolsElevation;
    const R = window.DetectLabToolsRouting;
    const M = window.DetectLabToolsMap;
    const S = window.DetectLabToolsStore;
    const Chart = window.DetectLabToolsProfileChart;
    if (!UI || !E || !M || !Chart) return { sync() {}, translate() {}, setActive() {}, onMapClick() {} };
    const icon = UI.icon;
    const { t, fmt } = UI.texts({
        title: ['Elevation Picker', 'Selector de elevație'],
        pick: ['Pick elevation on click', 'Alege elevația cu un clic'],
        pickHint: ['Click the map to read the terrain at a point. Each click replaces it.', 'Faceți clic pe hartă pentru a citi relieful într-un punct. Fiecare clic îl înlocuiește.'],
        profile: ['Profile / route', 'Profil / traseu'],
        profileHint: ['Click the map to place two points: the second measures the difference and samples the profile between them; a third starts a new pair.', 'Faceți clic pe hartă pentru a pune două puncte: al doilea măsoară diferența și eșantionează profilul dintre ele; al treilea începe o pereche nouă.'],
        reference: ['Sample Reference', 'Referință de eșantionare'],
        absolute: ['Absolute', 'Absolută'], lrm: ['LRM', 'LRM'],
        elevation: ['Elevation', 'Elevație'], heightVsMean: ['Height vs local mean', 'Înălțime față de media locală'],
        latlng: ['Lat, lng', 'Lat, lng'],
        reading: ['Reading the terrain around the point…', 'Se citește relieful din jurul punctului…'],
        slope: ['Slope', 'Pantă'], aspect: ['Aspect', 'Expoziție'], flat: ['flat', 'plan'],
        more: ['More readings', 'Mai multe măsurători'],
        sunlight: ['Sunlight', 'Lumină'], lit: ['Lit', 'Luminat'], self: ['Faces away', 'Cu spatele la soare'], cast: ['In shadow', 'În umbră'], below: ['Sun down', 'Soare sub orizont'],
        incidence: ['Sun incidence', 'Incidența soarelui'],
        svf: ['Sky view factor', 'Factor de vedere a cerului'],
        openness: ['Openness + / −', 'Deschidere + / −'],
        curvature: ['Curvature profile / plan', 'Curbură profil / plan'],
        tpi: ['TPI', 'TPI'], roughness: ['Roughness', 'Rugozitate'], tri: ['Ruggedness (TRI)', 'Accidentare (TRI)'],
        clearPoint: ['Clear point', 'Șterge punctul'],
        point: ['Point {n}', 'Punctul {n}'],
        distance: ['Distance', 'Distanță'], delta: ['Δ Elevation', 'Δ Elevație'],
        showLine: ['Show line on map', 'Arată linia pe hartă'],
        chart: ['Line profile / sight', 'Profilul liniei / vizibilitate'],
        path: ['Path', 'Traseu'], straight: ['Straight line', 'Linie dreaptă'], brouter: ['BRouter', 'BRouter'], valhalla: ['Valhalla', 'Valhalla'],
        routing: ['Routing profile', 'Profil de rutare'],
        foot: ['Hiking / foot', 'Drumeție / pietonal'], bike: ['Bike / trekking', 'Bicicletă / trekking'], car: ['Vehicle / car', 'Vehicul / auto'],
        pickTwo: ['Pick two points to sample the terrain along the line between them.', 'Alegeți două puncte pentru a eșantiona relieful de-a lungul liniei dintre ele.'],
        loading: ['Sampling the terrain along the line…', 'Se eșantionează relieful de-a lungul liniei…'],
        dock: ['Dock under the map', 'Andocați sub hartă'], undock: ['Undock', 'Anulați andocarea'],
        colorBySlope: ['Color by slope', 'Colorează după pantă'],
        los: ['Line of sight', 'Linie de vizibilitate'], mast: ['Mast height', 'Înălțime stâlp'],
        sightLine: ['Sight line', 'Linia de vizibilitate'], clear: ['Clear', 'Liberă'], blocked: ['Blocked by {n} m', 'Blocată de {n} m'],
        clearPoints: ['Clear points', 'Șterge punctele'],
        notEnough: ['Not enough terrain data along this line to draw a profile.', 'Nu sunt destule date de relief de-a lungul liniei pentru a desena profilul.'],
        noSource: ['No elevation source can be read here.', 'Nicio sursă de elevație nu poate fi citită aici.'],
        noData: ['No data at this point', 'Fără date în acest punct'],
        failed: ['Could not read the terrain: {why}', 'Relieful nu a putut fi citit: {why}'],
        slicer: ['Plane Slicer', 'Secționare plană'],
        slicerValue: ['Altitude', 'Altitudine'], slicerLrm: ['Height vs local mean', 'Înălțime față de media locală'],
        side: ['Paint', 'Vopsește'], belowSide: ['Below', 'Sub'], aboveSide: ['Above', 'Peste'],
        slicerOpacity: ['Opacity', 'Opacitate'], color: ['Color', 'Culoare'],
        tipElevation: ['Elevation of the terrain source at the point, metres. The terrain\'s true heights, not exaggerated.', 'Elevația sursei de relief în punct, în metri. Înălțimile reale ale reliefului, nu exagerate.'],
        tipLrm: ['Height above (+) or below (−) the local neighbourhood mean (LRM), metres.', 'Înălțimea peste (+) sau sub (−) media cartierului local (LRM), în metri.'],
        tipLatLng: ['Latitude and longitude, WGS 84 degrees (6 decimals ≈ 11 cm).', 'Latitudine și longitudine, grade WGS 84 (6 zecimale ≈ 11 cm).'],
        tipSlope: ['Steepest angle of the ground, degrees from horizontal (Horn\'s 3×3 gradient, as the Slope mode).', 'Unghiul cel mai abrupt al terenului, grade față de orizontală (gradientul Horn 3×3, ca modul Pantă).'],
        tipAspect: ['Compass direction the slope faces, downhill, degrees clockwise from north. Flat ground has none.', 'Direcția cardinală spre care privește panta, în aval, grade în sens orar de la nord. Terenul plan nu are așa ceva.'],
        tipSun: ['For the light of Hillshade and Hard Shadows: lit, facing away from the sun, in the shadow of the terrain, or the sun is down.', 'Pentru lumina din Umbre și Umbre dure: luminat, cu spatele la soare, în umbra reliefului sau soarele este sub orizont.'],
        tipIncidence: ['Angle between the sun and the perpendicular to the ground: 0° faces the sun square on, 90° and more gets none of it.', 'Unghiul dintre soare și perpendiculara pe teren: 0° privește soarele direct, 90° și peste nu primește lumină.'],
        tipSvf: ['Share of the sky visible from the point, percent: 100 on a plain or a summit, lower in a valley or a pit.', 'Ponderea cerului vizibilă din punct, în procente: 100 pe o câmpie sau un vârf, mai puțin într-o vale sau o groapă.'],
        tipOpenness: ['Mean angle from the zenith to the horizon over 8 directions: 90° on a plain, more on ridges, less in valleys. Negative openness looks down.', 'Unghiul mediu de la zenit la orizont pe 8 direcții: 90° pe o câmpie, mai mult pe creste, mai puțin în văi. Deschiderea negativă privește în jos.'],
        tipCurvature: ['Profile: curvature down the slope. Plan: across it. Negative is convex (a ridge), positive concave (a hollow).', 'Profil: curbura în josul pantei. Plan: de-a curmezișul. Negativ înseamnă convex (creastă), pozitiv concav (adâncitură).'],
        tipTpi: ['Topographic Position Index: the point\'s height above (+) or below (−) the mean of its 8 neighbours, metres.', 'Indicele de poziție topografică: înălțimea punctului peste (+) sau sub (−) media celor 8 vecini, în metri.'],
        tipRoughness: ['Highest minus lowest elevation of the point and its 8 neighbours, metres.', 'Cea mai mare minus cea mai mică elevație a punctului și a celor 8 vecini, în metri.'],
        tipTri: ['Terrain Ruggedness Index: square root of the sum of the squared height differences to the 8 neighbours, metres.', 'Indicele de accidentare a terenului: rădăcina pătrată a sumei pătratelor diferențelor de înălțime față de cei 8 vecini, în metri.']
    });

    const PIN = '#ef4444';
    const SUN_STATE = { lit: 'lit', self: 'self', cast: 'cast', 'below-horizon': 'below' };
    const prefs = {
        get(key, fallback) { return S ? S.prefs.get('elevation.' + key, fallback) : fallback; },
        set(key, value) { if (S) S.prefs.set('elevation.' + key, value); }
    };
    const oneOf = (value, list, fallback) => (list.includes(value) ? value : fallback);
    const state = {
        mode: null, // 'point' | 'profile' | null — which switch is on
        points: [], // { lng, lat, elevation, error }
        reference: prefs.get('reference', 'absolute') === 'lrm' ? 'lrm' : 'absolute',
        showLine: prefs.get('showLine', true) !== false,
        chart: prefs.get('chart', true) !== false,
        docked: prefs.get('docked', false) === true,
        colorBySlope: prefs.get('colorBySlope', false) === true,
        scheme: E.slopeScheme(prefs.get('scheme', 'default')).id,
        los: prefs.get('los', false) === true,
        mast: Math.max(0, Number(prefs.get('mast', 0)) || 0),
        path: oneOf(prefs.get('path', 'straight'), ['straight', 'brouter', 'valhalla'], 'straight'),
        routeProfile: oneOf(prefs.get('routeProfile', 'foot'), ['foot', 'bike', 'car'], 'foot'),
        more: prefs.get('more', false) === true,
        slicer: {
            on: false,
            reference: prefs.get('slicerReference', 'absolute') === 'lrm' ? 'lrm' : 'absolute',
            absolute: Number(prefs.get('slicerAbsolute', 1000)),
            lrm: Number(prefs.get('slicerLrm', 0)),
            side: prefs.get('slicerSide', 'below') === 'above' ? 'above' : 'below',
            color: /^#[0-9a-f]{6}$/i.test(prefs.get('slicerColor', '#3b82f6')) ? prefs.get('slicerColor', '#3b82f6') : '#3b82f6',
            opacity: Math.max(0, Math.min(1, Number(prefs.get('slicerOpacity', 0.6))))
        }
    };
    if (!Number.isFinite(state.slicer.absolute)) state.slicer.absolute = 1000;
    if (!Number.isFinite(state.slicer.lrm)) state.slicer.lrm = 0;
    if (!Number.isFinite(state.slicer.opacity)) state.slicer.opacity = 0.6;

    let pointData = null; // { key, loading, error, metrics, lrm, zoom, resolutionM }
    let profile = { key: '', points: [], loading: false, error: null };
    let pointToken = 0;
    let endsToken = 0;
    let profileToken = 0;
    let routeController = null;
    let chart = null;
    let dockEl = null;

    const find = (selector) => section.querySelector(selector);
    const referenceControl = () => `
        <div class="tl-setting"><span class="tl-label" data-tl="reference"></span>
            <div class="tl-seg" role="group" data-tl-aria="reference">
                <button type="button" data-ref="absolute" data-tl="absolute"></button>
                <button type="button" data-ref="lrm" data-tl="lrm"></button>
            </div></div>`;

    section.innerHTML = `
        <summary><span data-tl="title"></span></summary>
        <div class="tl-row"><label class="tl-switch"><input type="checkbox" data-action="pick"><i></i><span data-tl="pick"></span></label></div>
        <div class="tl-body" data-body="pick" hidden>
            <p class="tl-hint" data-tl="pickHint"></p>
            ${referenceControl()}
            <div class="tl-table" data-table="point" hidden></div>
            <button type="button" class="tl-text" data-action="clear-point" data-tl="clearPoint" hidden></button>
        </div>
        <div class="tl-row"><label class="tl-switch"><input type="checkbox" data-action="profile"><i></i><span data-tl="profile"></span></label></div>
        <div class="tl-body" data-body="profile" hidden>
            <p class="tl-hint" data-tl="profileHint"></p>
            ${referenceControl()}
            <div class="tl-points"></div>
            <div class="tl-metrics"></div>
            <div class="tl-row"><label class="tl-switch"><input type="checkbox" data-action="show-line"><i></i><span data-tl="showLine"></span></label></div>
            <div class="tl-row"><label class="tl-switch"><input type="checkbox" data-action="chart"><i></i><span data-tl="chart"></span></label></div>
            <div data-chart-body hidden>
                <div class="tl-setting"><span class="tl-label" data-tl="path"></span>
                    <select data-action="path" data-tl-aria="path">
                        <option value="straight" data-tl="straight"></option><option value="brouter" data-tl="brouter"></option><option value="valhalla" data-tl="valhalla"></option>
                    </select></div>
                <div class="tl-setting" data-routing><span class="tl-label" data-tl="routing"></span>
                    <select data-action="route-profile" data-tl-aria="routing">
                        <option value="foot" data-tl="foot"></option><option value="bike" data-tl="bike"></option><option value="car" data-tl="car"></option>
                    </select></div>
                <p class="tl-hint" data-chart-hint></p>
                <div class="tl-chart-bar"><button type="button" class="tl-text" data-action="dock"></button></div>
                <div class="tl-chart-slot"><div class="tl-chart" data-chart></div></div>
                <div class="tl-row"><label class="tl-switch"><input type="checkbox" data-action="color-slope"><i></i><span data-tl="colorBySlope"></span></label></div>
                <div data-slope hidden>
                    <div class="tl-setting"><select data-action="scheme" data-tl-aria="colorBySlope">
                        ${E.SLOPE_SCHEMES.map((s) => `<option value="${UI.esc(s.id)}">${UI.esc(s.name)}</option>`).join('')}
                    </select></div>
                    <div class="tl-legend"></div>
                </div>
                <div class="tl-row"><label class="tl-switch"><input type="checkbox" data-action="los"><i></i><span data-tl="los"></span></label></div>
                <div data-los hidden>
                    <div class="tl-setting"><span class="tl-label" data-tl="mast"></span>
                        <input type="number" min="0" step="1" data-action="mast" data-tl-aria="mast"><span class="tl-unit">m</span></div>
                    <div class="tl-row"><span data-tl="sightLine"></span><output data-los-result></output></div>
                </div>
            </div>
            <button type="button" class="tl-text" data-action="clear-points" data-tl="clearPoints" hidden></button>
        </div>
        <details class="tl-sub"><summary data-tl="slicer"></summary>
            <div class="tl-sub-body">
                <div class="tl-row"><label class="tl-switch"><input type="checkbox" data-action="slicer"><i></i><span data-tl="slicer"></span></label></div>
                <div data-slicer-body hidden>
                    <div class="tl-setting"><span class="tl-label" data-tl="reference"></span>
                        <div class="tl-seg" role="group" data-tl-aria="reference">
                            <button type="button" data-slicer-ref="absolute" data-tl="absolute"></button>
                            <button type="button" data-slicer-ref="lrm" data-tl="lrm"></button>
                        </div></div>
                    <div class="tl-setting"><span class="tl-label" data-slicer-label></span><output data-slicer-out></output>
                        <input type="range" data-action="slicer-value" data-slicer-range></div>
                    <div class="tl-setting"><span class="tl-label" data-tl="side"></span>
                        <div class="tl-seg" role="group" data-tl-aria="side">
                            <button type="button" data-side="below" data-tl="belowSide"></button>
                            <button type="button" data-side="above" data-tl="aboveSide"></button>
                        </div></div>
                    <div class="tl-setting"><span class="tl-label" data-tl="slicerOpacity"></span><output data-slicer-opacity-out></output>
                        <input type="range" min="0" max="100" step="5" data-action="slicer-opacity" data-tl-title="slicerOpacity"></div>
                    <div class="tl-setting"><span class="tl-label" data-tl="color"></span>
                        <input type="color" class="tl-swatch" data-action="slicer-color" data-tl-title="color"></div>
                </div>
            </div>
        </details>`;

    const chartHost = find('[data-chart]');
    const chartSlot = find('.tl-chart-slot');

    /* ── reading the terrain ────────────────────────────────────────────── */

    function sun() {
        const light = (window.DetectLabVisualization && window.DetectLabVisualization.light) || { azimuth: 315, altitude: 45 };
        return { azimuthDeg: Number(light.azimuth) || 0, altitudeDeg: Number(light.altitude) || 0 };
    }
    function scheme() {
        return E.slopeScheme(state.scheme);
    }
    function pinText(point) {
        if (point.error) return point.error;
        if (point.elevation === null || point.elevation === undefined) return '…';
        const lrm = state.reference === 'lrm';
        return (lrm && point.elevation > 0 ? '+' : '') + point.elevation.toFixed(1) + ' m';
    }

    /** Heights against the local mean along a path: one LRM box over the
     *  path's bounding box, read at the view's tile zoom (lowered while the
     *  box would be larger than the path reader allows), sampled at the path. */
    async function sampleLrmPath(source, coords, viewZoom, radiusPx) {
        const tileSize = Number(source.tileSize) || 256;
        const minzoom = Math.max(0, Math.floor(Number(source.minzoom) || 0));
        const maxzoom = Number.isFinite(source.maxzoom) ? source.maxzoom : 20;
        const pixels = (zoom) => coords.map((c) => E.worldPixel(c[0], c[1], tileSize * Math.pow(2, zoom)));
        const span = (list) => {
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            list.forEach((p) => { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); });
            return [x0, y0, x1, y1];
        };
        let z = Math.max(minzoom, Math.min(maxzoom, Math.floor(viewZoom) || 0));
        let pts = pixels(z);
        let box = span(pts);
        while ((box[2] - box[0] > E.MAX_PATH_PX || box[3] - box[1] > E.MAX_PATH_PX) && z > minzoom) {
            z--;
            pts = pixels(z);
            box = span(pts);
        }
        const world = tileSize * Math.pow(2, z);
        const x0 = Math.max(0, Math.floor(box[0]));
        const y0 = Math.max(0, Math.floor(box[1]));
        const x1 = Math.min(world, Math.ceil(box[2]) + 1);
        const y1 = Math.min(world, Math.ceil(box[3]) + 1);
        const width = x1 - x0;
        const height = y1 - y0;
        if (width <= 0 || height <= 0) return coords.map(() => null);
        // A lowered zoom covers more ground per pixel: the radius grows with it.
        const level = E.lrmLevel(radiusPx * Math.pow(2, (Math.floor(viewZoom) || 0) - z));
        const values = await E.localRelief(source, z, [x0, y0, x1, y1], width, height, level);
        return pts.map((p) => {
            const cx = Math.min(width - 1, Math.max(0, Math.floor(p[0]) - x0));
            const cy = Math.min(height - 1, Math.max(0, Math.floor(p[1]) - y0));
            const v = values[cy * width + cx];
            return Number.isFinite(v) ? v : null;
        });
    }

    /** The elevation of each picked point, for its pin and for the difference. */
    async function readEnds() {
        const source = M.source();
        /* Its own counter: a newer read of the ends supersedes this one, and
         * reading the single point's window must not cancel it. */
        const token = ++endsToken;
        for (const point of state.points) {
            if (!source) {
                point.elevation = null;
                point.error = t('noSource');
                continue;
            }
            try {
                const zoom = M.tileZoom(source);
                point.elevation = state.reference === 'lrm'
                    ? await E.lrmAt(source, point.lng, point.lat, M.radii().lrm, zoom)
                    : await E.samplePoint(source, point.lng, point.lat, zoom);
                point.error = point.elevation === null ? t('noData') : null;
            } catch (error) {
                point.elevation = null;
                point.error = String(error && error.message ? error.message : error);
            }
            if (token !== endsToken) return;
        }
        paint();
    }

    /** The window around the single picked point and the table's values. */
    async function readPoint() {
        const point = state.mode === 'point' ? state.points[0] : null;
        const token = ++pointToken;
        if (!point) {
            pointData = null;
            paint();
            return;
        }
        const source = M.source();
        if (!source) {
            pointData = { key: 'none', loading: false, error: t('noSource') };
            paint();
            return;
        }
        const radii = M.radii();
        const zoom = M.tileZoom(source);
        const windowRadius = Math.min(256, Math.max(radii.svf, radii.openness, radii.shadow, 2));
        const key = [point.lng, point.lat, source.id, zoom, windowRadius, state.reference].join('|');
        if (pointData && pointData.key === key) return;
        pointData = { key, loading: true };
        paint();
        try {
            const read = await E.sampleWindow(source, point.lng, point.lat, windowRadius, zoom);
            if (token !== pointToken) return;
            const metrics = E.computePointMetrics(read.window, { svfRadiusPx: radii.svf, opennessRadiusPx: radii.openness, shadowRadiusPx: radii.shadow, sun: sun() });
            const lrm = state.reference === 'lrm' ? await E.lrmAt(source, point.lng, point.lat, radii.lrm, zoom) : null;
            if (token !== pointToken) return;
            pointData = {
                key,
                loading: false,
                metrics,
                lrm,
                zoom: read.zoom,
                resolutionM: (read.window.resXM + read.window.resYM) / 2,
                error: metrics.elevation === null ? t('noData') : null
            };
        } catch (error) {
            if (token !== pointToken) return;
            pointData = { key, loading: false, error: fmt('failed', { why: String(error && error.message ? error.message : error) }) };
        }
        paint();
    }

    /** The profile between the two picked points. */
    async function readProfile() {
        const token = ++profileToken;
        if (routeController) {
            routeController.abort();
            routeController = null;
        }
        const [a, b] = state.points;
        if (state.mode !== 'profile' || !a || !b || !state.chart) {
            profile = { key: '', points: [], loading: false, error: null };
            paint();
            return;
        }
        const source = M.source();
        if (!source) {
            profile = { key: 'none', points: [], loading: false, error: t('noSource') };
            paint();
            return;
        }
        const zoom = M.tileZoom(source);
        const key = [a.lng, a.lat, b.lng, b.lat, state.path, state.routeProfile, state.reference, source.id, zoom].join('|');
        if (profile.key === key) return;
        profile = { key, points: [], loading: true, error: null };
        paint();
        try {
            let coords;
            if (state.path === 'straight') {
                coords = E.straightPath(a, b, E.PROFILE_SAMPLES);
            } else {
                routeController = new AbortController();
                const route = await R.fetchRoute(state.path, state.routeProfile, { lng: a.lng, lat: a.lat }, { lng: b.lng, lat: b.lat }, routeController.signal);
                // The router snaps the ends to the nearest routable way: the real
                // picks are stitched on, so the line and the profile meet the pins.
                coords = [[a.lng, a.lat], ...R.resamplePath(route.coords, E.PROFILE_SAMPLES), [b.lng, b.lat]];
            }
            if (token !== profileToken) return;
            const elevations = state.reference === 'lrm'
                ? await sampleLrmPath(source, coords, zoom, M.radii().lrm)
                : await E.samplePath(source, coords, zoom);
            if (token !== profileToken) return;
            profile = { key, points: E.profilePoints(coords, elevations), loading: false, error: null };
        } catch (error) {
            if (token !== profileToken || (error && error.name === 'AbortError')) return;
            profile = { key, points: [], loading: false, error: fmt('failed', { why: String(error && error.message ? error.message : error) }) };
        }
        paint();
    }

    function reread() {
        readEnds();
        readPoint();
        readProfile();
    }

    /* ── the map ────────────────────────────────────────────────────────── */

    function lineSegments(points) {
        const runs = [];
        if (state.colorBySlope) {
            const classes = scheme().classes;
            E.slopeSegments(points, E.profileSlopes(points).grades, classes).forEach(({ from, to, band }) => {
                const color = classes[band].color;
                const last = runs[runs.length - 1];
                if (last && last.color === color && last.to === from) {
                    last.coords.push([points[to].lng, points[to].lat]);
                    last.to = to;
                } else {
                    runs.push({ color, coords: [[points[from].lng, points[from].lat], [points[to].lng, points[to].lat]], to });
                }
            });
            if (runs.length) return runs;
        }
        // By elevation: the perceptual ramp, quantised so a run of samples shares one colour.
        let lo = Infinity;
        let hi = -Infinity;
        points.forEach((p) => {
            if (p.elevation === null) return;
            lo = Math.min(lo, p.elevation);
            hi = Math.max(hi, p.elevation);
        });
        const span = hi - lo || 1;
        let prev = -1;
        points.forEach((p, i) => {
            if (p.elevation === null) {
                prev = -1;
                return;
            }
            if (prev >= 0) {
                const color = E.elevationColor(Math.round(((p.elevation - lo) / span) * 16) / 16);
                const last = runs[runs.length - 1];
                if (last && last.color === color && last.to === prev) {
                    last.coords.push([p.lng, p.lat]);
                    last.to = i;
                } else {
                    runs.push({ color, coords: [[points[prev].lng, points[prev].lat], [p.lng, p.lat]], to: i });
                }
            }
            prev = i;
        });
        if (!runs.length && points.length >= 2) {
            const first = points[0];
            const last = points[points.length - 1];
            runs.push({ color: '#3b82f6', coords: [[first.lng, first.lat], [last.lng, last.lat]] });
        }
        return runs;
    }
    function paintMap() {
        const single = state.mode === 'point' ? state.points[0] : null;
        if (single) M.marker('elevation-point', { lng: single.lng, lat: single.lat, color: PIN, label: pinText(single) });
        else M.remove('elevation-point');
        const [a, b] = state.mode === 'profile' ? state.points : [];
        if (a) M.marker('elevation-a', { lng: a.lng, lat: a.lat, color: PIN, label: pinText(a) });
        else M.remove('elevation-a');
        if (b) M.marker('elevation-b', { lng: b.lng, lat: b.lat, color: PIN, label: pinText(b), hollow: true });
        else M.remove('elevation-b');
        if (state.mode === 'profile' && state.showLine && profile.points.length >= 2) {
            M.line('elevation-line', { segments: lineSegments(profile.points), width: 3, opacity: 1 });
        } else {
            M.remove('elevation-line');
        }
    }
    function paintSlicer() {
        const s = state.slicer;
        if (!s.on) {
            M.slicer(null);
            return;
        }
        const hex = s.color;
        M.slicer({
            value: s.reference === 'lrm' ? s.lrm : s.absolute,
            side: s.side,
            color: [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)],
            opacity: s.opacity,
            reference: s.reference,
            lrmRadius: M.radii().lrm
        });
    }

    /* ── the panel ──────────────────────────────────────────────────────── */

    const cell = (value, digits, unit) => (value === null || value === undefined || !Number.isFinite(value) ? '–' : value.toFixed(digits) + unit);
    const row = (labelKey, value, tipKey) => `<div class="tl-trow"><span${tipKey ? ` title="${UI.esc(t(tipKey))}"` : ''}>${UI.esc(t(labelKey))}</span><span class="tl-tval">${UI.esc(value)}</span></div>`;

    function renderPoint() {
        const host = find('[data-table="point"]');
        const clear = find('[data-action="clear-point"]');
        const point = state.mode === 'point' ? state.points[0] : null;
        host.hidden = !point;
        clear.hidden = !point;
        if (!point) {
            host.innerHTML = '';
            return;
        }
        const data = pointData;
        const lrm = state.reference === 'lrm';
        let value = '<span class="tl-big is-empty">…</span>';
        if (data && !data.loading) {
            const v = lrm ? data.lrm : data.metrics ? data.metrics.elevation : null;
            value = v === null || v === undefined ? '<span class="tl-big is-empty">–</span>' : `<span class="tl-big">${lrm && v > 0 ? '+' : ''}${v.toFixed(1)}</span><span class="tl-unit"> m</span>`;
        }
        let html = `<div class="tl-thead" title="${UI.esc(t(lrm ? 'tipLrm' : 'tipElevation'))}"><span class="tl-cap">${UI.esc(t(lrm ? 'heightVsMean' : 'elevation'))}</span>${value}</div>`;
        html += row('latlng', UI.latlng(point), 'tipLatLng');
        if (data && data.loading) html += `<p class="tl-note">${UI.esc(t('reading'))}</p>`;
        if (data && data.error) html += `<p class="tl-note">${UI.esc(data.error)}</p>`;
        const m = data && data.metrics;
        if (m) {
            html += row('slope', cell(m.slopeDeg, 1, '°'), 'tipSlope');
            html += row('aspect', m.aspectDeg === null ? (m.slopeDeg !== null ? t('flat') : '–') : m.aspectDeg.toFixed(0) + '° ' + E.cardinalOf(m.aspectDeg), 'tipAspect');
            const more = [
                row('sunlight', m.sun ? t(SUN_STATE[m.sun.state] || 'lit') : '–', 'tipSun'),
                row('incidence', m.sun ? m.sun.incidenceDeg.toFixed(0) + '° · ' + (m.sun.illumination * 100).toFixed(0) + ' %' : '–', 'tipIncidence'),
                row('svf', cell(m.svfPct, 1, ' %'), 'tipSvf'),
                row('openness', m.opennessPosDeg === null ? '–' : m.opennessPosDeg.toFixed(1) + '° / ' + cell(m.opennessNegDeg, 1, '°'), 'tipOpenness'),
                row('curvature', m.curvature ? m.curvature.profile.toFixed(2) + ' / ' + m.curvature.plan.toFixed(2) : '–', 'tipCurvature'),
                row('tpi', cell(m.tpiM, 2, ' m'), 'tipTpi'),
                row('roughness', cell(m.roughnessM, 2, ' m'), 'tipRoughness'),
                row('tri', cell(m.triM, 2, ' m'), 'tipTri')
            ].join('');
            html += `<details class="tl-more" data-action="more"${state.more ? ' open' : ''}><summary>${UI.esc(t('more'))}</summary>${more}</details>`;
        }
        host.innerHTML = html;
    }

    function applyDock() {
        const wanted = state.docked && state.mode === 'profile' && state.chart;
        if (wanted) {
            if (!dockEl) {
                dockEl = document.createElement('div');
                dockEl.className = 'tl-dock';
                (document.querySelector('.map-frame') || document.body).appendChild(dockEl);
            }
            if (chartHost.parentElement !== dockEl) dockEl.appendChild(chartHost);
            dockEl.hidden = false;
        } else {
            if (chartHost.parentElement !== chartSlot) chartSlot.appendChild(chartHost);
            if (dockEl) dockEl.hidden = true;
        }
    }

    function renderProfile() {
        const body = find('[data-body="profile"]');
        body.hidden = state.mode !== 'profile';
        find('.tl-points').innerHTML = state.points.map((p, i) => `
            <div class="tl-point"><span class="tl-dot${i ? ' is-hollow' : ''}"></span><span>${UI.esc(fmt('point', { n: i + 1 }))}</span>
                <span class="tl-coords">${UI.esc(UI.latlng(p))}</span><span class="tl-tval">${UI.esc(pinText(p))}</span></div>`).join('');
        const [a, b] = state.points;
        let metrics = '';
        if (a && b) {
            metrics += row('distance', UI.distance(E.haversine([a.lng, a.lat], [b.lng, b.lat])));
            const delta = a.elevation !== null && a.elevation !== undefined && b.elevation !== null && b.elevation !== undefined ? b.elevation - a.elevation : null;
            metrics += row('delta', delta === null ? '–' : (delta > 0 ? '+' : '') + delta.toFixed(1) + ' m');
        }
        find('.tl-metrics').innerHTML = metrics;
        find('[data-action="clear-points"]').hidden = !state.points.length;
        find('[data-action="show-line"]').checked = state.showLine;
        find('[data-action="chart"]').checked = state.chart;
        const chartBody = find('[data-chart-body]');
        chartBody.hidden = !state.chart;
        let drawable = false;
        if (state.chart) {
            find('[data-action="path"]').value = state.path;
            find('[data-routing]').hidden = state.path === 'straight';
            find('[data-action="route-profile"]').value = state.routeProfile;
            const hint = find('[data-chart-hint]');
            hint.textContent = '';
            if (state.points.length < 2) hint.textContent = t('pickTwo');
            else if (profile.loading && profile.points.length < 2) hint.textContent = t('loading');
            else if (profile.error) hint.textContent = profile.error;
            else {
                const active = scheme();
                if (!chart) chart = Chart.create(chartHost, { onHover });
                drawable = chart.update({
                    key: profile.key,
                    points: profile.points,
                    mastHeightM: state.mast,
                    showLineOfSight: state.los,
                    colorBySlope: state.colorBySlope,
                    classes: active.classes,
                    unit: active.unit
                });
                if (!drawable) hint.textContent = profile.loading ? t('loading') : t('notEnough');
            }
            hint.hidden = !!drawable;
            chartHost.hidden = !drawable;
            find('[data-action="dock"]').textContent = state.docked ? t('undock') : t('dock');
            find('[data-action="dock"]').disabled = !drawable;
            find('[data-action="color-slope"]').checked = state.colorBySlope;
            find('[data-slope]').hidden = !state.colorBySlope;
            find('[data-action="scheme"]').value = state.scheme;
            find('.tl-legend').innerHTML = scheme().classes.map((c) => `<span class="tl-legend-item"><i style="background:${UI.esc(c.color)}"></i>${UI.esc(c.label)}${UI.esc(scheme().unit)}</span>`).join('');
            find('[data-action="los"]').checked = state.los;
            find('[data-los]').hidden = !state.los;
            find('[data-action="mast"]').value = state.mast;
            const sight = state.los && drawable ? E.computeLineOfSight(profile.points, state.mast) : null;
            find('[data-los-result]').textContent = !sight ? '–' : sight.clear ? t('clear') : fmt('blocked', { n: sight.maxIntrusionM.toFixed(1) });
        }
        applyDock();
    }

    function renderSlicer() {
        const s = state.slicer;
        find('[data-action="slicer"]').checked = s.on;
        find('[data-slicer-body]').hidden = !s.on;
        section.querySelectorAll('[data-slicer-ref]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.slicerRef === s.reference)));
        const range = find('[data-slicer-range]');
        const lrm = s.reference === 'lrm';
        range.min = lrm ? -100 : -100;
        range.max = lrm ? 100 : 8000;
        range.step = 1;
        range.value = lrm ? s.lrm : s.absolute;
        find('[data-slicer-label]').textContent = t(lrm ? 'slicerLrm' : 'slicerValue');
        find('[data-slicer-out]').textContent = (lrm && s.lrm > 0 ? '+' : '') + Math.round(lrm ? s.lrm : s.absolute) + ' m';
        section.querySelectorAll('[data-side]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.side === s.side)));
        const opacity = find('[data-action="slicer-opacity"]');
        opacity.value = Math.round(s.opacity * 100);
        find('[data-slicer-opacity-out]').textContent = Math.round(s.opacity * 100) + ' %';
        find('[data-action="slicer-color"]').value = s.color;
    }

    function paint() {
        find('[data-action="pick"]').checked = state.mode === 'point';
        find('[data-action="profile"]').checked = state.mode === 'profile';
        find('[data-body="pick"]').hidden = state.mode !== 'point';
        section.querySelectorAll('[data-ref]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.ref === state.reference)));
        renderPoint();
        renderProfile();
        renderSlicer();
        paintMap();
        paintSlicer();
    }

    function onHover(index) {
        const point = index === null || index === undefined ? null : profile.points[index];
        if (!point || state.mode !== 'profile') M.remove('elevation-hover');
        else M.marker('elevation-hover', { lng: point.lng, lat: point.lat, color: '#111827', hollow: true });
    }

    /* ── what the controls do ───────────────────────────────────────────── */

    function clear() {
        state.points = [];
        pointData = null;
        profile = { key: '', points: [], loading: false, error: null };
        M.remove('elevation-hover');
    }
    /** The switches: each arms its own tool; switching from one to the other
     *  keeps the last point (a single point becomes the profile's first, a
     *  profile's last point the single one); turning either off clears. */
    function setMode(mode, on) {
        if (!on) {
            if (state.mode === mode) {
                state.mode = null;
                clear();
                ctx.release('elevation');
            }
            paint();
            return;
        }
        if (mode === 'point') state.points = state.points.slice(-1);
        state.mode = mode;
        ctx.claim('elevation');
        reread();
    }
    function onMapClick(position) {
        if (!state.mode) return;
        const point = { lng: position.lng, lat: position.lat, elevation: undefined, error: null };
        if (state.mode === 'point') {
            state.points = [point];
            pointData = null;
        } else if (state.points.length >= 2) {
            state.points = [point];
            profile = { key: '', points: [], loading: false, error: null };
        } else {
            state.points = state.points.concat(point);
        }
        reread();
    }

    section.addEventListener('click', (event) => {
        const button = event.target.closest('button');
        if (!button || !section.contains(button)) return;
        if (button.dataset.ref) {
            state.reference = button.dataset.ref;
            prefs.set('reference', state.reference);
            pointData = null;
            state.points.forEach((p) => { p.elevation = undefined; p.error = null; });
            reread();
        } else if (button.dataset.slicerRef) {
            state.slicer.reference = button.dataset.slicerRef;
            prefs.set('slicerReference', state.slicer.reference);
            renderSlicer();
            paintSlicer();
        } else if (button.dataset.side) {
            state.slicer.side = button.dataset.side;
            prefs.set('slicerSide', state.slicer.side);
            renderSlicer();
            paintSlicer();
        } else if (button.dataset.action === 'clear-point' || button.dataset.action === 'clear-points') {
            clear();
            paint();
            reread();
        } else if (button.dataset.action === 'dock') {
            state.docked = !state.docked;
            prefs.set('docked', state.docked);
            renderProfile();
        }
    });
    section.addEventListener('change', (event) => {
        const target = event.target;
        const action = target.dataset.action;
        if (target.tagName === 'DETAILS' && action === 'more') {
            state.more = target.open;
            prefs.set('more', state.more);
            return;
        }
        switch (action) {
            case 'pick': setMode('point', target.checked); break;
            case 'profile': setMode('profile', target.checked); break;
            case 'show-line':
                state.showLine = target.checked;
                prefs.set('showLine', state.showLine);
                paint();
                break;
            case 'chart':
                state.chart = target.checked;
                prefs.set('chart', state.chart);
                reread();
                break;
            case 'path':
                state.path = target.value;
                prefs.set('path', state.path);
                readProfile();
                break;
            case 'route-profile':
                state.routeProfile = target.value;
                prefs.set('routeProfile', state.routeProfile);
                readProfile();
                break;
            case 'color-slope':
                state.colorBySlope = target.checked;
                prefs.set('colorBySlope', state.colorBySlope);
                paint();
                break;
            case 'scheme':
                state.scheme = E.slopeScheme(target.value).id;
                prefs.set('scheme', state.scheme);
                paint();
                break;
            case 'los':
                state.los = target.checked;
                prefs.set('los', state.los);
                paint();
                break;
            case 'mast':
                state.mast = Math.max(0, Number(target.value) || 0);
                prefs.set('mast', state.mast);
                paint();
                break;
            case 'slicer':
                state.slicer.on = target.checked;
                renderSlicer();
                paintSlicer();
                break;
            case 'slicer-opacity':
                state.slicer.opacity = Math.max(0, Math.min(1, Number(target.value) / 100));
                prefs.set('slicerOpacity', state.slicer.opacity);
                renderSlicer();
                paintSlicer();
                break;
            case 'slicer-color':
                state.slicer.color = target.value;
                prefs.set('slicerColor', state.slicer.color);
                paintSlicer();
                break;
            default: break;
        }
    });
    section.addEventListener('input', (event) => {
        const target = event.target;
        if (target.dataset.action !== 'slicer-value') return;
        const value = Number(target.value);
        if (state.slicer.reference === 'lrm') {
            state.slicer.lrm = value;
            prefs.set('slicerLrm', value);
        } else {
            state.slicer.absolute = value;
            prefs.set('slicerAbsolute', value);
        }
        find('[data-slicer-out]').textContent = (state.slicer.reference === 'lrm' && value > 0 ? '+' : '') + Math.round(value) + ' m';
        paintSlicer();
    });

    function translate() {
        UI.labels(section, t);
        paint();
    }
    function sync() {
        paint();
    }
    /** Another click tool took the map: this one lets go and clears. */
    function setActive(on) {
        if (on || !state.mode) return;
        state.mode = null;
        clear();
        paint();
    }
    /** The map on screen changed (2D ⇄ 3D, another source): read it again. */
    function onView() {
        M.invalidate();
        pointData = null;
        state.points.forEach((p) => { p.elevation = undefined; p.error = null; });
        reread();
    }
    translate();
    return { sync, translate, setActive, onMapClick, onView, state };
};
