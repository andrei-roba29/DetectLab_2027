/* Colour ramps of the Options section: the generated library
 * (js/terrain-ramps-library.js) and the few lines that turn a ramp choice into
 * what the kernels draw (js/terrain-tiles.js) and what the previews show.
 *
 * A ramp choice is a string in settings[key].ramp:
 *   'classic/…', 'topqgs/…', 'topo/…', 'cet/…', 'sdr/…', 'temp/…', 'topobath/…'
 *       the library (tools/build-ramp-library.mjs)
 *   'builtin/…'  the ramps DetectLab had before the library
 *   'custom'     settings[key].customStops = [{ value, color }, …], with
 *                settings[key].customDiscrete for hard bands
 *   a bare effect name ('lrm', 'tpi', …)  the older per-effect ramps of
 *                js/terrain-reference.js, still read for stored choices
 * resolve() always answers { stops: [[position 0..1, '#rrggbbaa'], …],
 * discrete, lo, hi }: the ramp's own bounds are lo..hi, which is the range a
 * layer uses until its own Min/Max are set. */
(function (root) {
    'use strict';
    const library = root.DETECTLAB_RAMP_LIBRARY || { categories: [], ramps: {} };
    // The ramps DetectLab shipped before the library, with the ranges they
    // were drawn over. 'terrain' stays the default of the elevation tint.
    const builtin = {
        terrain: { name: 'Terrain|Relief', colors: ['#368755', '#fecf71', '#fe87b4'], lo: 0, hi: 2500 },
        earth: { name: 'Earth|Pământ', colors: ['#0a537a', '#377f57', '#e6d995', '#956543', '#fffdf3'], lo: 0, hi: 2500 },
        viridis: { name: 'Viridis', colors: ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'], lo: 0, hi: 1 },
        magma: { name: 'Magma', colors: ['#000004', '#51127c', '#b73779', '#fc8961', '#fcfdbf'], lo: 0, hi: 1 },
        diverge: { name: 'Blue–red|Albastru–roșu', colors: ['#164a90', '#f7f7f7', '#ac262d'], lo: -1, hi: 1 },
        gray: { name: 'Gray|Gri', colors: ['#000000', '#ffffff'], lo: 0, hi: 1 },
        compass: {
            name: 'Compass|Busolă',
            colors: ['#e74d41', '#efd95c', '#5dd478', '#36bce2', '#5255c5', '#cc51ae', '#e74d41'],
            lo: 0,
            hi: 360
        }
    };
    const rgba = (color) => {
        const hex = String(color).toLowerCase();
        return /^#[0-9a-f]{6}$/.test(hex) ? hex + 'ff' : hex;
    };
    const even = (colors) => colors.map((color, i) => [colors.length > 1 ? i / (colors.length - 1) : 0, rgba(color)]);
    function fromValues(list) {
        const lo = list[0][0],
            hi = list[list.length - 1][0];
        return {
            stops: list.map(([value, color]) => [hi > lo ? (value - lo) / (hi - lo) : 0, rgba(color)]),
            discrete: false,
            lo,
            hi
        };
    }
    function fromCustom(list, discrete) {
        const sorted = list
            .filter((stop) => stop && Number.isFinite(Number(stop.value)) && stop.color)
            .map((stop) => [Number(stop.value), rgba(stop.color)])
            .sort((a, b) => a[0] - b[0]);
        if (sorted.length < 2) return null;
        const lo = sorted[0][0],
            hi = sorted[sorted.length - 1][0];
        const stops = [];
        sorted.forEach(([value, color], i) => {
            // Hard bands hold a colour until the next stop: equal values collapse.
            if (discrete && i < sorted.length - 1 && sorted[i + 1][0] <= value) return;
            stops.push([hi > lo ? (value - lo) / (hi - lo) : 0, color]);
        });
        if (hi === lo) stops.push([1, sorted[0][1]]);
        return { stops, discrete: !!discrete, lo, hi };
    }
    function get(id) {
        const entry = library.ramps[id];
        if (entry) {
            const stops = [];
            for (let i = 0; i < entry.s.length; i += 2) stops.push([entry.s[i], rgba(entry.s[i + 1])]);
            return { id, name: entry.n, stops, discrete: !!entry.d, lo: entry.lo, hi: entry.hi, author: entry.a, license: entry.l };
        }
        const own = builtin[String(id).replace(/^builtin\//, '')];
        if (own && (String(id).startsWith('builtin/') || !library.ramps[id])) {
            const ramp = even(own.colors);
            return { id, name: own.name, stops: ramp, discrete: false, lo: own.lo, hi: own.hi, author: 'DetectLab', license: '' };
        }
        return null;
    }
    /** The ids of one tab, in the library's order; Classic ends with DetectLab's own. */
    function list(category) {
        const prefix = category + '/';
        const ids = Object.keys(library.ramps).filter((id) => id.startsWith(prefix));
        if (category === 'classic') ids.push(...Object.keys(builtin).map((id) => 'builtin/' + id));
        return ids;
    }
    /** What a layer's settings draw: stops over 0..1 and the ramp's own range. */
    function resolve(p) {
        if (!p || typeof p !== 'object') return get('builtin/gray');
        if (p.ramp === 'custom') {
            const custom = Array.isArray(p.customStops) && p.customStops.length >= 2 ? fromCustom(p.customStops, p.customDiscrete) : null;
            if (custom) return custom;
            const legacy = [p.low, p.middle, p.high].every((c) => typeof c === 'string') ? even([p.low, p.middle, p.high]) : null;
            if (legacy) return { stops: legacy, discrete: false, lo: 0, hi: 1 };
        }
        const ramp = get(p.ramp);
        if (ramp) return ramp;
        const reference = root.DLTerrainReference && root.DLTerrainReference.ramps && root.DLTerrainReference.ramps[p.ramp];
        if (reference) return fromValues(reference);
        return get('builtin/gray');
    }
    /** A CSS gradient of a resolved ramp, as the preview strip shows it. */
    function gradient(ramp, invert) {
        const stops = ramp.stops;
        const parts = [];
        stops.forEach(([position, color], i) => {
            const at = (100 * position).toFixed(2) + '%';
            parts.push(color + ' ' + at);
            // Hard bands: the same colour again where the next stop begins.
            if (ramp.discrete && i < stops.length - 1) parts.push(color + ' ' + (100 * stops[i + 1][0]).toFixed(2) + '%');
        });
        return `linear-gradient(to ${invert ? 'left' : 'right'},${parts.join(',')})`;
    }
    /** The stops of the ramp behind a choice, as the custom editor lists them. */
    function stopsOf(p) {
        const ramp = resolve(p);
        const span = ramp.hi - ramp.lo || 1;
        return ramp.stops.map(([position, color]) => ({ value: ramp.lo + position * span, color: color.slice(0, 7) }));
    }
    root.DLTerrainRamps = {
        categories: library.categories,
        get,
        list,
        resolve,
        gradient,
        stopsOf
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.DLTerrainRamps;
})(typeof window !== 'undefined' ? window : globalThis);
