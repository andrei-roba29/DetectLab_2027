/* Each control owns a typed value. Only serializable parameters go to the
 * renderer; file handles and DOM nodes stay on the main thread. */
window.buildTerrainOptions = function (rows, refresh, openLayers) {
    'use strict';
    const settings = {},
        fields = [],
        groups = {},
        files = {},
        names = {};
    const ro = () => window._currentLang?.() === 'ro';
    const text = (label) => label.split('|')[Number(ro())] || label.split('|')[0];
    const captions = [],
        previews = [];
    function node(parent, tag, label, cls) {
        const el = document.createElement(tag);
        if (label) {
            el.textContent = text(label);
            captions.push([el, label]);
        }
        if (cls) el.className = cls;
        parent.append(el);
        return el;
    }
    const panels = {};
    for (const [id, row] of Object.entries(rows)) {
        panels[id] = row.el.querySelector('.vm-options');
        settings[id] = {};
        groups[id] = [];
    }
    let parent, key, mode;
    function section(id) {
        parent = panels[id];
        key = mode = id;
    }
    const title = (label) => node(panels[mode], 'strong', label, 'vm-heading');
    function field(id, label, type, value, attrs = {}, options = null) {
        const target = key,
            group = mode,
            data = settings[key];
        const line = node(parent, 'label', null, 'vm-setting');
        node(line, 'span', label);
        const input = node(line, options ? 'select' : 'input');
        if (options) {
            for (const [v, name] of Object.entries(options)) node(input, 'option', name).value = v;
        } else input.type = type;
        Object.assign(input, attrs);
        input.dataset.param = id;
        input.dataset.target = target;
        data[id] = value;
        if (type === 'checkbox') input.checked = value;
        else input.value = value;
        const output = type === 'range' && node(line, 'output', String(value));
        if (output) input.oninput = () => (output.textContent = input.value);
        fields.push({ input, line, data, id, output });
        input.onchange = () => {
            const next =
                type === 'checkbox'
                    ? input.checked
                    : typeof value === 'number'
                      ? Number(input.value)
                      : input.value;
            if (
                !input.checkValidity() ||
                (id === 'min' && next >= data.max) ||
                (id === 'max' && next <= data.min) ||
                (id === 'inner' && next > data.radius) ||
                (target === 'dominance' && id === 'radius' && next < data.inner)
            ) {
                input.value = data[id];
                if (output) output.textContent = data[id];
                return;
            }
            data[id] = next;
            if (
                ['azimuth', 'altitude'].includes(id) &&
                ['phong', 'shade', 'shadow', 'buildings'].includes(target)
            ) {
                for (const k of ['phong', 'shade', 'shadow', 'buildings']) settings[k][id] = next;
            }
            if (target !== group && id !== 'enabled') data.enabled = true;

            if (target === 'base' && id === 'source' && !['local', 'none', 'osm'].includes(next)) {
                const historical = ['2012', '2018', '2021'].indexOf(next);
                window.setArcgisBasemap(historical < 0 ? next : 'imagery');
                window.setSatPeriod?.(historical < 0 ? 3 : historical);
            }
            if (target === 'phong' && id === 'albedo') {
                rows.base.range.value = next;
                refresh('base');
            }
            if (target === 'contours' && id === 'metric') {
                data.value =
                    {
                        elevation: 500,
                        slope: 30,
                        aspect: 180,
                        tri: 10,
                        roughness: 10,
                        ratio: 50,
                        shadow: 0.5,
                        phong: 0.5,
                        matcap: 0.5
                    }[next] ?? 0;
            }
            update();
            refresh(group, id, target);
        };
        return input;
    }
    const check = (id, label, value = false) => field(id, label, 'checkbox', value);
    const range = (id, label, value, min, max, step = 1) => field(id, label, 'range', value, { min, max, step });
    const number = (id, label, value, min = -12000, max = 12000) =>
        field(id, label, 'number', value, { min, max, step: 'any', required: true });
    const color = (id, label, value) => field(id, label, 'color', value);
    const select = (id, label, value, options) => field(id, label, 'select', value, {}, options);
    function group(id, label, enabled = false) {
        key = id;
        names[id] = label;
        groups[mode].push(id);
        settings[id] = {};
        const panel = node(panels[mode], 'details', null, 'vm-sub');
        panel.dataset.effect = id;
        const summary = node(panel, 'summary');
        parent = summary;
        const input = check('enabled', label, enabled);
        // Only the checkbox changes visibility. The rest of the row opens the
        // settings, even when the effect has not yet been switched on.
        const caption = input.previousElementSibling;
        caption.id = 'vm-label-' + id;
        summary.append(caption);
        input.setAttribute('aria-labelledby', caption.id);
        input.parentElement.addEventListener('click', (e) => e.stopPropagation());
        parent = node(panel, 'div', null, 'vm-controls');
        range('opacity', 'Opacity %|Opacitate %', { aspect: 50, shadow: 60, buildings: 50 }[id] ?? 100, 0, 100);
    }
    function palette(ramp, min, max, unit = '') {
        const reference = window.DLTerrainReference.ramps[key];
        select('ramp', 'Color ramp|Paletă', reference ? key : ramp, {
            ...(reference
                ? {
                      [key]:
                          key === 'slope' ? 'PlanTopo' : key === 'aspect' ? 'Compass · 360°' : 'Default|Implicit'
                  }
                : {}),
            gray: 'Gray|Gri',
            earth: 'Earth|Pământ',
            terrain: 'Terrain|Relief',
            ...(key === 'aspect' ? {} : { compass: 'Compass|Busolă' }),
            slope: 'PlanTopo',
            viridis: 'Viridis',
            magma: 'Magma',
            diverge: 'Blue–red|Albastru–roșu',
            custom: 'Custom|Personalizată'
        });
        previews.push({ el: node(parent, 'div', null, 'vm-preview'), data: settings[key] });
        color('low', 'Low|Jos', '#14558e');
        color('middle', 'Middle|Centru', '#e8ecd4');
        color('high', 'High|Sus', '#ac262d');
        number('min', 'Min ' + unit, min);
        number('max', 'Max ' + unit, max);
        check('symmetric', 'Symmetric around 0|Simetric față de 0', min === -max);
        check('invert', 'Invert ramp|Inversează paleta');
    }
    function sun() {
        range('azimuth', 'Light direction °|Azimut lumină °', 315, 0, 360);
        range('altitude', 'Light altitude °|Altitudine lumină °', 45, 1, 90);
        const limits = key === 'shade' ? [0, 1, 0.01] : [0.1, 10, 0.1];
        range('exaggeration', 'Exaggeration ×|Exagerare ×', 1, ...limits);
    }
    function folder(id, label) {
        const wrap = node(parent, 'div', null, 'vm-folder');
        node(wrap, 'span', label);
        const input = node(wrap, 'input');
        input.type = 'file';
        input.multiple = true;
        input.webkitdirectory = true;
        const status = node(wrap, 'small');
        input.onchange = () => {
            const tiles = new Map();
            for (const file of input.files) {
                const match = file.webkitRelativePath.match(/(?:^|\/)(\d+\/\d+\/\d+)\.(png|jpe?g|webp)$/i);
                if (match) tiles.set(match[1], file);
            }
            files[id] = tiles;
            status.textContent = tiles.size + ' XYZ';
            if (id === 'base') settings.base.source = 'local';
            else {
                settings.difference.enabled = true;
                settings.difference.source = 'local';
            }
            update();
            refresh(id);
        };
    }
    /* The elevation sources are read again on every update(): a source added
     * later (a terrain source of your own, from the Sources section) joins
     * both selects without rebuilding the panel. */
    const sourceSelects = [];
    let sourceIds = null;
    function syncSources() {
        const current = window.terrainRasterSources();
        const ids = Object.keys(current).join('\n');
        if (ids !== sourceIds) {
            sourceIds = ids;
            for (const { input, data, local } of sourceSelects) {
                input.replaceChildren();
                if (local) node(input, 'option', local).value = 'local';
                for (const [id, s] of Object.entries(current)) node(input, 'option', s.label || id).value = id;
                if (data.source in current || data.source === 'local') input.value = data.source;
            }
        }
        return current;
    }
    section('shade');
    const sources = syncSources();
    const labels = Object.fromEntries(Object.entries(sources).map(([id, s]) => [id, s.label || id]));
    sourceSelects.push({
        input: select(
            'source',
            'Elevation source · all modes|Sursă elevație · toate modurile',
            Object.keys(labels)[0],
            labels
        ),
        data: settings.shade
    });
    const credit = node(parent, 'small');
    select('method', 'Hillshade method|Metodă', 'combined', {
        combined: 'Combined',
        standard: 'Standard',
        aspect: 'Aspect · Multidir Colors',
        duotone: 'Duotone NW/NE',
        igor: 'Igor',
        basic: 'Basic'
    });
    sun();
    color('shadow', 'Shadow|Umbră', '#000000');
    color('highlight', 'Highlight|Lumină', '#ffffff');
    color('accent', 'Accent', '#808080');
    section('base');
    select('source', 'Basemap|Hartă de bază', 'imagery', {
        imagery: 'World Imagery',
        topographic: 'Topographic',
        terrain: 'World Terrain',
        2012: 'Copernicus 2012',
        2018: 'Copernicus 2018',
        2021: 'Copernicus 2021',
        osm: 'OpenStreetMap',
        local: 'Local XYZ',
        none: 'None|Fără hartă'
    });
    folder('base', 'Local XYZ · z/x/y.png, .jpg, .webp');
    const library = node(parent, 'button', 'Layers & overlays|Straturi și suprapuneri', 'vm-library');
    library.type = 'button';
    library.onclick = (e) => {
        e.stopPropagation();
        openLayers.click();
    };
    section('hypsometry');
    settings.elevation = settings.hypsometry;
    palette('terrain', 0, 2500, 'm');
    section('relief');
    group('lrm', 'Local Relief Model · LRM', true);
    select('radius', 'Smoothing radius · px|Rază de netezire · px', 16, {
        2: '2',
        4: '4',
        8: '8',
        16: '16',
        32: '32',
        64: '64'
    });
    palette('diverge', -20, 20, 'm');
    group('difference', 'nDSM / Difference');
    sourceSelects.push({
        input: select('source', 'DEM B', 'local', { local: 'Local XYZ', ...labels }),
        data: settings.difference,
        local: 'Local XYZ'
    });
    number('offset', 'Offset · m', 0);
    number('deadband', 'Deadband · m|Prag · m', 0, 0);
    folder('relief', 'DEM B · local XYZ (z/x/y.png)');
    select('encoding', 'Encoding B|Codificare B', 'default', {
        default: 'RGB · offset 32768',
        mapbox: 'Terrain-RGB'
    });
    check('reverse', 'B − A (default A − B)|B − A (implicit A − B)');
    palette('diverge', -25, 25, 'm');
    for (const [id, name] of [
        ['svf', 'Sky View Factor · SVF'],
        ['openness', 'Openness'],
        ['dominance', 'Local Dominance']
    ]) {
        group(id, name);
        if (id === 'openness') check('negative', 'Negative openness|Deschidere negativă');
        if (id === 'dominance') {
            select('inner', 'Inner radius · px|Rază interioară · px', 8, {
                2: '2',
                4: '4',
                8: '8',
                16: '16',
                32: '32',
                64: '64'
            });
            number('observer', 'Observer height · m|Înălțime observator · m', 1.6, 0, 200);
        }
        if (id !== 'dominance')
            select('precision', 'Precision|Precizie', 'fast', {
                fast: 'Fast · 8|Rapid · 8',
                precise: 'Precise · 8|Precis · 8'
            });
        if (id === 'dominance')
            select('radius', 'Outer radius · px|Rază exterioară · px', 32, {
                2: '2',
                4: '4',
                8: '8',
                16: '16',
                32: '32',
                64: '64'
            });
        else range('radius', 'Search radius · px|Rază de căutare · px', 8, 1, 64);
        if (id === 'svf') palette('gray', 0, 100, '%');
        else if (id === 'openness') palette('gray', -15, 15, '°');
        else palette('gray', -5, 15, '°');
    }
    section('analysis');
    title('Surface derivatives|Derivate de suprafață');
    group('slope', 'Slope|Pantă', true);
    palette('slope', 0, 55, '°');
    group('aspect', 'Aspect|Orientare');
    range('shift', 'Aspect shift °|Decalaj °', 0, -180, 180);
    palette('compass', 0, 360, '°');
    group('curvature', 'Curvature|Curbură');
    select('type', 'Type|Tip', 'combined', {
        profile: 'Profile',
        plan: 'Plan',
        combined: 'Combined · Laplacian',
        gaussian: 'Gaussian · det Hessian',
        casorati: 'Casorati'
    });
    palette('diverge', -1, 1);
    title('Neighborhood statistics|Statistici de vecinătate');
    group('tpi', 'Topographic Position · TPI');
    palette('diverge', -20, 20, 'm');
    group('tri', 'Terrain Ruggedness · TRI');
    palette('viridis', 0, 50, 'm');
    group('roughness', 'Roughness|Rugozitate');
    palette('magma', 0, 50, 'm');
    group('shape', 'Shape Index');
    palette('diverge', -1, 1);
    title('Principal components|Componente principale');
    group('blobness', 'Blobness');
    palette('magma', 0, 50);
    group('ratio', 'Eigenvalue Ratio');
    palette('viridis', 0, 100, '%');
    group('orientation', 'Dominant Orientation');
    palette('compass', 0, 180, '°');
    section('lighting');
    group('phong', 'Phong', true);
    sun();
    check('camera', 'Camera-relative azimuth|Azimut relativ la cameră', true);
    check('live', 'Live · multiply + highlights|Live · multiplicare + reflexii', true);
    range('count', 'Lights|Lumini', 1, 1, 3);
    color('color', 'Light 1|Lumină 1', '#ffffff');
    for (const i of [2, 3]) {
        color('color' + i, `Light ${i}|Lumină ${i}`, i === 2 ? '#4a90d9' : '#b8692e');
        range('azimuth' + i, `Azimuth ${i} °|Azimut ${i} °`, i === 2 ? 45 : 135, 0, 360);
        range('altitude' + i, `Altitude ${i} °|Altitudine ${i} °`, 35, 1, 90);
    }
    range('albedo', 'Albedo · basemap %|Albedo · hartă de bază %', 100, 0, 100);
    range('ambient', 'Ambient|Ambiental', 0.35, 0, 1, 0.05);
    range('diffuse', 'Diffuse strength|Difuzie', 0.8, 0, 1, 0.05);
    range('specular', 'Specular strength|Reflexie', 0.2, 0, 1, 0.05);
    range('gloss', 'Gloss|Luciu', 32, 1, 100);
    range('rim', 'Fresnel rim|Contur Fresnel', 0, 0, 1, 0.05);
    check('dark', 'Dark rim|Contur întunecat');
    range('falloff', 'Rim falloff|Atenuare', 3, 1, 16, 0.5);
    group('matcap', 'Matcap');
    select('material', 'Material', 'clay_studio', {
        normal_sphere: 'Normal Sphere',
        duotone_sphere: 'Duotone NW/NE Sphere',
        basic_1: 'Basic 1',
        basic_2: 'Basic 2',
        basic_dark: 'Basic Dark',
        basic_side: 'Basic Side-Lit',
        ceramic_dark: 'Ceramic Dark',
        ceramic_lightbulb: 'Ceramic Lightbulb',
        clay_brown: 'Clay Brown',
        clay_muddy: 'Clay Muddy',
        clay_studio: 'Clay Studio',
        jade: 'Jade',
        metal_anisotropic: 'Metal Anisotropic',
        metal_carpaint: 'Metal Carpaint',
        metal_lead: 'Metal Lead',
        metal_shiny: 'Metal Shiny',
        pearl: 'Pearl',
        resin: 'Resin',
        skin: 'Skin',
        toon: 'Toon'
    });
    check('camera', 'Camera-relative rotation|Rotație relativă la cameră', true);
    range('azimuth', 'Sphere rotation °|Rotație sferă °', 0, 0, 360);
    range('exaggeration', 'Exaggeration ×|Exagerare ×', 1, 0.1, 10, 0.1);
    group('shadow', 'Terrain shadows|Umbre de teren');
    sun();
    color('color', 'Shadow|Umbră', '#000000');
    range('radius', 'Search radius · px|Rază de căutare · px', 256, 1, 256);
    check('soft', 'Soft edges|Margini difuze', true);
    group('buildings', 'Buildings · vector shadows|Clădiri · umbre vectoriale');
    select('source', 'Buildings|Clădiri', 'osm', { osm: 'OpenFreeMap · z13+', local: 'GeoJSON' });
    node(parent, 'small', 'OpenFreeMap © OpenMapTiles, data © OpenStreetMap contributors · ODbL');
    const footprints = node(parent, 'div', null, 'vm-folder');
    node(footprints, 'span', 'Buildings · GeoJSON (WGS84)|Clădiri · GeoJSON (WGS84)');
    const input = node(footprints, 'input');
    input.type = 'file';
    input.accept = '.geojson,.json';
    const result = node(footprints, 'small');
    input.onchange = async () => {
        const file = input.files[0];
        if (!file) return;
        try {
            if (file.size > 10000000) throw Error();
            const features = JSON.parse(await file.text()).features;
            const shapes = [];
            for (const { geometry, properties } of features) {
                const polygons =
                    geometry?.type === 'MultiPolygon'
                        ? geometry.coordinates
                        : geometry?.type === 'Polygon'
                          ? [geometry.coordinates]
                          : [];
                for (const rings of polygons) {
                    const points = rings[0];
                    if (
                        !points ||
                        points.length < 3 ||
                        !points.every(
                            ([x, y]) =>
                                Number.isFinite(x) &&
                                Number.isFinite(y) &&
                                Math.abs(x) <= 180 &&
                                Math.abs(y) <= 85.05
                        )
                    )
                        continue;
                    const height = parseFloat(properties?.height) || 3 * Number(properties?.['building:levels']);
                    shapes.push({ height: height > 0 && height < 2000 ? height : null, points });
                }
            }
            if (!shapes.length) throw Error();
            files.lighting = shapes;
            result.textContent = shapes.length + ' ' + text('buildings|clădiri');
            settings.buildings.source = 'local';
            settings.buildings.enabled = true;
            update();
            refresh('lighting');
        } catch {
            result.textContent = text('Invalid GeoJSON or over 10 MB|GeoJSON invalid sau peste 10 MB');
        }
    };
    number('height', 'Default height · m|Înălțime implicită · m', 9, 1, 1000);
    range('azimuth', 'Light direction °|Azimut lumină °', 315, 0, 360);
    range('altitude', 'Light altitude °|Altitudine lumină °', 45, 1, 90);
    color('color', 'Shadow|Umbră', '#24202b');
    section('contours');
    check('lines', 'Show contour lines|Curbe de nivel', true);
    check('labels', 'Contour labels|Etichete curbe');
    select('reference', 'Reference|Referință', 'elevation', { elevation: 'Elevation|Altitudine', lrm: 'LRM' });
    number('minor', 'Minor · m (0 = off)|Secundare · m (0 = oprit)', 50, 0);
    number('major', 'Major · m|Principale · m', 250, 0.1);
    range('width', 'Width · px|Grosime · px', 1, 1, 4);
    color('minorColor', 'Minor|Secundare', '#816037');
    color('majorColor', 'Major|Principale', '#423322');
    title('GeoGrid');
    check('grid', 'Show graticules|Grilă geografică', true);
    check('gridLabels', 'Grid labels|Etichete grilă');
    range('density', 'Density|Densitate', 1, 0.5, 4, 0.5);
    range('gridWidth', 'Width · px|Grosime · px', 1, 0.5, 4, 0.5);
    color('gridColor', 'Color|Culoare', '#38556b');
    title('Iso-line');
    check('iso', 'Show iso-line|Afișează izolinia');
    const metrics = { elevation: 'Elevation|Altitudine' };
    for (const id of [...groups.analysis, 'lrm', 'phong', 'matcap', 'shadow']) metrics[id] = names[id];
    select('metric', 'Measure|Mărime', 'elevation', metrics);
    check('repeat', 'Repeated intervals|Intervale repetate');
    number('value', 'Exact value|Valoare exactă', 500);
    number('interval', 'Interval', 100, 0.001);
    range('smoothing', 'Smoothing · px|Netezire · px', 0, 0, 16);
    range('isoWidth', 'Width · px|Grosime · px', 2, 1, 4);
    color('isoColor', 'Color|Culoare', '#e24a21');
    check('teeth', 'Cliff teeth|Hașuri de abrupt');
    check('fill', 'Fill above|Umple deasupra');
    range('fillOpacity', 'Fill opacity %|Opacitate umplere %', 30, 0, 100);
    section('background');
    select('color', 'Background · sky in 3D|Fundal · cer în 3D', '#e3edf7', {
        '#fafafa': 'White|Alb',
        '#0a1526': 'Night|Noapte',
        '#e3edf7': 'Day|Zi'
    });
    function update() {
        footprints.hidden = settings.buildings.source !== 'local';
        credit.textContent = syncSources()[settings.shade.source]?.attribution || '';
        panels.relief.querySelector('.vm-folder').hidden = settings.difference.source !== 'local';
        settings.phong.albedo = Number(rows.base.range.value);
        for (const { el, data } of previews) {
            el.style.background = `linear-gradient(to ${data.invert ? 'left' : 'right'},${window.terrainRampStops(data).join(',')})`;
        }
        for (const { input, line, data, id, output } of fields) {
            if (input.type === 'checkbox') input.checked = data[id];
            else if (input.value !== String(data[id])) input.value = data[id];
            if (output) output.textContent = data[id];
            line.hidden =
                (data === settings.difference && id === 'encoding' && data.source !== 'local') ||
                (data === settings.phong &&
                    ((/^[a-z]+[23]$/.test(id) && (!data.live || Number(id.slice(-1)) > data.count)) ||
                        (!data.live && ['count', 'color'].includes(id)))) ||
                (data === settings.shade &&
                    ((id === 'accent' && data.method !== 'standard') ||
                        (id === 'altitude' && !['basic', 'combined'].includes(data.method)) ||
                        (['aspect', 'duotone'].includes(data.method) && !['method', 'source'].includes(id)))) ||
                (['low', 'middle', 'high'].includes(id) && data.ramp !== 'custom') ||
                (id === 'interval' && !data.repeat) ||
                (id === 'value' && data.repeat) ||
                (id === 'fillOpacity' && (!data.fill || data.repeat)) ||
                (id === 'fill' && data.repeat) ||
                (id === 'teeth' && data.metric !== 'slope');
        }
    }
    function translate() {
        for (const [el, label] of captions) el.textContent = text(label);
    }
    update();
    return { settings, groups, files, update, translate };
};
