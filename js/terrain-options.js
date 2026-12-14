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
                type === 'checkbox' ? input.checked : typeof value === 'number' ? Number(input.value) : input.value;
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
            if (target !== group && id !== 'enabled') data.enabled = true;
            if (target === 'shade' && id !== 'method' && data.method === 'service') data.method = 'standard';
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
            refresh(group);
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
        range('opacity', 'Opacity %|Opacitate %', 100, 0, 100);
    }
    function palette(ramp, min, max, unit = '') {
        select('ramp', 'Color ramp|Paletă', ramp, {
            gray: 'Gray|Gri',
            earth: 'Earth|Pământ',
            terrain: 'Terrain|Relief',
            compass: 'Compass|Busolă',
            slope: 'Slope|Pantă',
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
        check('symmetric', 'Symmetric around 0|Simetric față de 0');
        check('invert', 'Invert ramp|Inversează paleta');
    }
    function sun() {
        range('azimuth', 'Light direction °|Azimut lumină °', 315, 0, 360);
        range('altitude', 'Light altitude °|Altitudine lumină °', 45, 1, 90);
        range('exaggeration', 'Exaggeration ×|Exagerare ×', 1, 0.1, 10, 0.1);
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
            else settings.difference.enabled = true;
            update();
            refresh(id);
        };
    }
    section('shade');
    select('method', 'Hillshade method|Metodă', 'service', {
        service: 'Esri World Hillshade',
        combined: 'Combined',
        standard: 'Standard',
        aspect: 'Aspect · Multidir Colors',
        duotone: 'Duotone NW/NE',
        igor: 'Igor',
        basic: 'Basic'
    });
    sun();
    color('shadow', 'Shadow|Umbră', '#141414');
    color('highlight', 'Highlight|Lumină', '#ffffff');
    color('accent', 'Accent', '#858585');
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
    range('radius', 'Smoothing radius · px|Rază de netezire · px', 5, 1, 64);
    palette('gray', -10, 10, 'm');
    group('difference', 'nDSM / Difference');
    folder('relief', 'DEM B · local XYZ (z/x/y.png)');
    select('encoding', 'Encoding B|Codificare B', 'default', {
        default: 'RGB · offset 32768',
        mapbox: 'Terrain-RGB'
    });
    check('reverse', 'B − A (default A − B)|B − A (implicit A − B)');
    palette('diverge', -20, 20, 'm');
    for (const [id, name] of [
        ['svf', 'Sky View Factor · SVF'],
        ['openness', 'Openness'],
        ['dominance', 'Local Dominance']
    ]) {
        group(id, name);
        if (id === 'openness') check('negative', 'Negative openness|Deschidere negativă');
        if (id === 'dominance') {
            range('inner', 'Inner radius · px|Rază interioară · px', 1, 1, 32);
            number('observer', 'Observer height · m|Înălțime observator · m', 1.6, 0, 200);
        }
        select('precision', 'Precision|Precizie', 'fast', {
            fast: 'Fast · 8|Rapid · 8',
            precise: 'Precise · 16|Precis · 16'
        });
        range('radius', 'Search radius · px|Rază de căutare · px', 8, 1, 64);
        if (id === 'svf') palette('gray', 0, 1);
        else if (id === 'openness') palette('gray', 60, 120, '°');
        else palette('diverge', -15, 15, '°');
    }
    section('analysis');
    title('Surface derivatives|Derivate de suprafață');
    group('slope', 'Slope|Pantă', true);
    palette('slope', 0, 45, '°');
    group('aspect', 'Aspect|Orientare');
    range('shift', 'Aspect shift °|Decalaj °', 0, -180, 180);
    palette('compass', 0, 360, '°');
    group('curvature', 'Curvature|Curbură');
    select('type', 'Type|Tip', 'mean', {
        profile: 'Profile',
        plan: 'Plan',
        mean: 'Mean / Combined',
        gaussian: 'Gaussian · det Hessian',
        casorati: 'Casorati'
    });
    palette('diverge', -0.1, 0.1);
    title('Neighborhood statistics|Statistici de vecinătate');
    group('tpi', 'Topographic Position · TPI');
    palette('diverge', -5, 5, 'm');
    group('tri', 'Terrain Ruggedness · TRI');
    palette('viridis', 0, 25, 'm');
    group('roughness', 'Roughness|Rugozitate');
    palette('magma', 0, 15, 'm');
    group('shape', 'Shape Index');
    palette('diverge', -1, 1);
    title('Principal components|Componente principale');
    group('blobness', 'Blobness');
    palette('magma', 0, 0.05);
    group('ratio', 'Eigenvalue Ratio');
    palette('viridis', 0, 100, '%');
    group('orientation', 'Dominant Orientation');
    palette('compass', -90, 90, '°');
    section('lighting');
    group('phong', 'Phong', true);
    sun();
    check('camera', 'Camera-relative azimuth|Azimut relativ la cameră');
    color('color', 'Material', '#808080');
    range('albedo', 'Albedo · basemap %|Albedo · hartă de bază %', 100, 0, 100);
    range('ambient', 'Ambient|Ambiental', 0.1, 0, 1, 0.05);
    range('diffuse', 'Diffuse strength|Difuzie', 0.8, 0, 1, 0.05);
    range('specular', 'Specular strength|Reflexie', 0.25, 0, 1, 0.05);
    range('gloss', 'Gloss|Luciu', 16, 1, 100);
    range('rim', 'Fresnel rim|Contur Fresnel', 0.15, 0, 1, 0.05);
    range('falloff', 'Rim falloff|Atenuare', 3, 1, 16, 0.5);
    group('matcap', 'Matcap');
    select('material', 'Material', 'clay', { clay: 'Clay|Argilă', chrome: 'Chrome|Crom' });
    color('color', 'Color|Culoare', '#ba7758');
    check('camera', 'Camera-relative rotation|Rotație relativă la cameră');
    range('azimuth', 'Sphere rotation °|Rotație sferă °', 0, 0, 360);
    range('exaggeration', 'Exaggeration ×|Exagerare ×', 1, 0.1, 10, 0.1);
    group('shadow', 'Terrain shadows|Umbre de teren');
    sun();
    color('color', 'Shadow|Umbră', '#171923');
    range('radius', 'Search radius · px|Rază de căutare · px', 24, 1, 96);
    check('soft', 'Soft edges|Margini difuze');
    group('buildings', 'Buildings · vector shadows|Clădiri · umbre vectoriale');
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
                                Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 180 && Math.abs(y) <= 85.05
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
        settings.phong.albedo = Number(rows.base.range.value);
        for (const { el, data } of previews) {
            el.style.background = `linear-gradient(to ${data.invert ? 'left' : 'right'},${window.terrainRampStops(data).join(',')})`;
        }
        for (const { input, line, data, id, output } of fields) {
            if (input.type === 'checkbox') input.checked = data[id];
            else if (input.value !== String(data[id])) input.value = data[id];
            if (output) output.textContent = data[id];
            line.hidden =
                (data.method === 'aspect' &&
                    ['shadow', 'highlight', 'accent', 'altitude', 'exaggeration'].includes(id)) ||
                (data.method === 'duotone' && ['shadow', 'highlight'].includes(id)) ||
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
