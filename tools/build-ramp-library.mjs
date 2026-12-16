#!/usr/bin/env node
// Builds js/terrain-ramps-library.js from the color ramps of Iconem's
// terrain-viewer (MIT): the hand-curated "classic" set, Peter Kovesi's CET
// colormaps, the SDR++ set, and the cpt-city palettes the reference offers
// under its Top Qgs / Topo / Temp / TopoBath tabs.
//
//   node tools/build-ramp-library.mjs <terrain-viewer checkout>/lib
//
// Only the cpt-city palettes that may be redistributed are copied: an open
// licence (GPL, CC, MIT, Apache) and cpt-city's own distribute=yes. The rest
// (other / otherok / freeuse / non-commercial / distribute=no) are left out,
// so the library needs no licence filter of its own. Per-ramp author and
// licence travel with each ramp and are listed in js/vendor/terrain-ramps-NOTICE.txt.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const libDir = process.argv[2] && path.resolve(process.argv[2]);
if (!libDir || !fs.existsSync(path.join(libDir, 'color-ramps.ts'))) {
    console.error('usage: node tools/build-ramp-library.mjs <terrain-viewer checkout>/lib');
    process.exit(1);
}
const read = (file) => fs.readFileSync(path.join(libDir, file), 'utf8');

/**
 * The object or array literal a `const <name>… = ` declaration assigns,
 * evaluated with `scope` in view (the few helpers such a literal calls).
 */
function literal(source, name, scope = {}) {
    const start = source.search(new RegExp('(?:export\\s+)?const\\s+' + name + '\\b'));
    if (start < 0) throw Error('not found: ' + name);
    let i = start + source.slice(start).match(/const\s+/)[0].length + name.length;
    for (let depth = 0; i < source.length; i++) {
        const c = source[i];
        if (c === '"' || c === "'" || c === '`') {
            const quote = c;
            for (i++; source[i] !== quote; i++) if (source[i] === '\\') i++;
        } else if (c === '/' && source[i + 1] === '/') {
            while (source[i] !== '\n') i++;
        } else if (c === '/' && source[i + 1] === '*') {
            i = source.indexOf('*/', i + 2) + 1;
        } else if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') depth--;
        else if (c === '=' && depth === 0 && source[i + 1] !== '=' && source[i - 1] !== '=' && !'=!<>+-*/&|'.includes(source[i - 1])) {
            // `=>` and the type annotation's own brackets were skipped above.
            let j = i + 1;
            while (/\s/.test(source[j])) j++;
            if (source[j] !== '{' && source[j] !== '[') continue;
            const open = source[j];
            const close = open === '{' ? '}' : ']';
            let level = 0;
            for (i = j; i < source.length; i++) {
                const d = source[i];
                if (d === '"' || d === "'" || d === '`') {
                    const quote = d;
                    for (i++; source[i] !== quote; i++) if (source[i] === '\\') i++;
                } else if (d === '/' && source[i + 1] === '/') {
                    while (source[i] !== '\n') i++;
                } else if (d === '/' && source[i + 1] === '*') {
                    i = source.indexOf('*/', i + 2) + 1;
                } else if (d === open) level++;
                else if (d === close && --level === 0) break;
            }
            const names = Object.keys(scope);
            return new Function(...names, 'return (' + source.slice(j, i + 1) + ')')(...names.map((k) => scope[k]));
        }
    }
    throw Error('no literal: ' + name);
}

const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(Number(v))));
function hex(r, g, b, a = 255) {
    const h = (v) => clamp255(v).toString(16).padStart(2, '0');
    const alpha = clamp255(a);
    return '#' + h(r) + h(g) + h(b) + (alpha === 255 ? '' : h(alpha));
}
/** css colour → #rrggbb[aa]; the formats the reference's own ramps are written in. */
function css(value) {
    const s = String(value).trim().toLowerCase();
    let m = s.match(/^rgba?\(([^)]+)\)$/);
    if (m) {
        const parts = m[1].split(/[,/\s]+/).filter(Boolean);
        const channel = (v) => (v.endsWith('%') ? (parseFloat(v) / 100) * 255 : parseFloat(v));
        return hex(channel(parts[0]), channel(parts[1]), channel(parts[2]), parts[3] == null ? 255 : channel(parts[3]) * 255);
    }
    m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/);
    if (!m) throw Error('unsupported colour ' + value);
    const d = m[1];
    if (d.length === 3) return hex(parseInt(d[0] + d[0], 16), parseInt(d[1] + d[1], 16), parseInt(d[2] + d[2], 16));
    return hex(parseInt(d.slice(0, 2), 16), parseInt(d.slice(2, 4), 16), parseInt(d.slice(4, 6), 16), d.length === 8 ? parseInt(d.slice(6, 8), 16) : 255);
}
function hsv(h, s, v) {
    const f = (n) => {
        const k = (n + h / 60) % 6;
        return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    };
    return [f(5) * 255, f(3) * 255, f(1) * 255];
}

const round = (v) => Math.round(v * 1e5) / 1e5;
/** A maplibre ["interpolate", ["linear"], ["elevation"], stop, colour, …] expression. */
function fromExpression(colors) {
    const stops = [];
    for (let i = 3; i + 1 < colors.length; i += 2) stops.push([Number(colors[i]), css(colors[i + 1])]);
    return stops;
}
/**
 * [[value, colour], …] over the ramp's own domain → the stored, normalised
 * form: positions in 0..1 between the ramp's lo and hi.
 * A stepped ramp (d = 1) holds each stop's colour until the next stop, so
 * equal positions collapse to the later colour; a continuous one keeps the
 * reference's fixDomain nudge (a repeated stop moves 1 % into the next gap).
 */
function pack(stops, extra, discrete = false) {
    const sorted = stops.filter(([v, c]) => Number.isFinite(v) && c).sort((a, b) => a[0] - b[0]);
    if (!sorted.length) throw Error('empty ramp');
    const values = sorted.map((s) => s[0]);
    const colors = sorted.map((s) => s[1]);
    const lo = values[0];
    const hi = values[values.length - 1];
    const kept = [];
    for (let i = 0; i < values.length; i++) {
        if (discrete && i < values.length - 1 && values[i + 1] <= values[i]) continue;
        if (!discrete && i > 0 && i < values.length - 1 && values[i] === values[i - 1])
            values[i] = values[i - 1] + 0.01 * (values[i + 1] - values[i - 1]);
        kept.push(i);
    }
    const s = [];
    for (const i of kept) s.push(hi > lo ? round((values[i] - lo) / (hi - lo)) : 0, colors[i]);
    if (hi === lo) s.push(1, colors[0]);
    return { lo, hi, s, ...extra };
}
// ── classic: the reference's hand-curated set, plus its stepped slope classes ──
const slopeSource = read('profile-slope.ts');
const pctOfDeg = (deg) => Math.tan((deg * Math.PI) / 180) * 100;
const bands = (bounds, colors, unit) =>
    colors.map((color, i) => ({
        min: i === 0 ? 0 : unit === '°' ? pctOfDeg(bounds[i - 1]) : bounds[i - 1],
        color
    }));
const schemes = literal(slopeSource, 'SLOPE_SCHEMES', { SLOPE_CLASSES: literal(slopeSource, 'SLOPE_CLASSES'), pctOfDeg, bands });
const SLOPE_CLASS_RAMP_MAX_DEG = 55;
const slopeClassRamps = Object.fromEntries(
    schemes.map((scheme) => {
        const stops = scheme.classes.map((c) => ({ value: Math.atan(c.min / 100) * (180 / Math.PI), color: c.color }));
        const all = [...stops, { value: SLOPE_CLASS_RAMP_MAX_DEG, color: stops[stops.length - 1].color }];
        return [
            `slope-classes-${scheme.id}`,
            {
                name: `Slope classes: ${scheme.name}`,
                colors: ['interpolate', ['linear'], ['elevation'], ...all.flatMap((s) => [s.value, s.color])],
                continuous: false
            }
        ];
    })
);
const classic = literal(read('color-ramps.ts'), 'colorRampsClassic', { slopeClassRamps });

// ── CET (Peter Kovesi, CC BY 4.0) and SDR++ ──
const cet = literal(read('cpt-city/cet-colormaps.ts'), 'colorRampsCet');
const sdr = literal(read('cpt-city/sdr-colormaps.ts'), 'colorRampsSdr');

// ── cpt-city .cpt palettes (lib/cpt-city/cpt2js-stops.ts, without chroma-js) ──
const LINE_SEPARATOR = /[ ,\t:]+/;
const parseValue = (value) => {
    const v = String(value).trim();
    if (v.endsWith('%')) return parseFloat(v) / 100;
    if (['N', 'nv', 'null'].includes(v)) return null;
    if (['B', 'F', 'default'].includes(v)) return undefined;
    return parseFloat(v);
};
const parseColor = (color, model) => {
    if (Array.isArray(color)) {
        const [r, g, b] = color.slice(0, 3).map((v) => parseFloat(v));
        const a = color.length === 4 ? (parseFloat(color[3]) / 255) * 255 : 255;
        const rgb = model === 'hsv' ? hsv(r, g, b) : [r, g, b];
        return hex(rgb[0], rgb[1], rgb[2], a);
    }
    if (/^\d+$/.test(String(color))) return hex(Number(color), Number(color), Number(color));
    return css(color);
};
function parseCpt(content) {
    const lines = content.split('\n').map((l) => l.trim());
    const data = lines.filter((l) => l && !l.startsWith('#'));
    const gmt4 = data.some((l) => l.split(LINE_SEPARATOR).length >= 8);
    const gmt5 = !gmt4 && data.some((l) => /\d+-\d+-\d+/.test(l) || /\d+\/\d+\/\d+/.test(l));
    const model = ((lines.find((l) => l.startsWith('#') && l.includes('COLOR_MODEL = ')) || '').match(/COLOR_MODEL = ([a-zA-Z]+)/) || [])[1];
    const mode = model ? model.toLowerCase() : 'rgb';
    if (!['rgb', 'hsv'].includes(mode)) return null;
    const entries = [];
    const push = (value, color) => {
        const v = parseValue(value);
        if (v == null) return;
        entries.push([v, parseColor(color, mode)]);
    };
    for (const line of data) {
        const f = line.split(LINE_SEPARATOR);
        if (gmt4) {
            if (f.length === 8 || f.length === 9) {
                push(f[0], [f[1], f[2], f[3]]);
                push(f[4], [f[5], f[6], f[7]]);
            } else if (f.length === 4 || f.length === 5) push(f[0], [f[1], f[2], f[3]]);
        } else if (gmt5) {
            const split = (c) => (c.split(/[-/]/).length === 1 ? c : c.split(/[-/]/));
            if (f.length === 4 || f.length === 5) {
                push(f[0], split(f[1]));
                push(f[2], split(f[3]));
            } else if (f.length === 2 || f.length === 3) push(f[0], split(f[1]));
        } else if (f.length === 5) push(f[0], [f[1], f[2], f[3], f[4]]);
        else if (f.length === 4) push(f[0], [f[1], f[2], f[3]]);
        else if (f.length === 2) push(f[0], f[1]);
    }
    if (entries.length < 2) return null;
    // lib/color-ramps.ts: a palette with many equal neighbours is stepped.
    let stepped = 0;
    for (let i = 0; i + 1 < entries.length; i++) if (entries[i][1] === entries[i + 1][1]) stepped++;
    return { stops: entries, discrete: stepped / (entries.length - 1) >= 0.3 };
}

const OPEN = ['gpl', 'gplv2', 'gpl3', 'cc3', 'cc4', 'ccnc', 'mit', 'apache'];
const TABS = [
    ['classic', 'Classic'],
    ['topqgs', 'Top Qgs'],
    ['topo', 'Topo'],
    ['cet', 'CET'],
    ['sdr', 'SDR'],
    ['temp', 'Temp'],
    ['topobath', 'TopoBath']
];
const CATEGORY = {
    classic: { author: 'Iconem · terrain-viewer', license: 'MIT', source: 'lib/color-ramps.ts (colorRampsClassic)' },
    cet: { author: 'Peter Kovesi', license: 'cc4', source: 'lib/cpt-city/cet-colormaps.ts (github.com/holoviz/colorcet)' },
    sdr: { author: 'SDRPlusPlus Community Edition', license: 'gpl3', source: 'lib/cpt-city/sdr-colormaps.ts' }
};

const ramps = {};
const notice = [];
const skipped = {};
const add = (id, entry, meta) => {
    if (ramps[id]) throw Error('duplicate ramp id ' + id);
    ramps[id] = entry;
    notice.push({ id, name: entry.n, author: entry.a, license: entry.l, source: meta });
};

for (const [key, ramp] of Object.entries(classic)) {
    const entry = pack(fromExpression(ramp.colors), {
        n: ramp.name,
        d: ramp.continuous === false ? 1 : 0,
        a: CATEGORY.classic.author,
        l: CATEGORY.classic.license
    }, ramp.continuous === false);
    add('classic/' + key, entry, CATEGORY.classic.source);
}
for (const [category, set] of [['cet', cet], ['sdr', sdr]]) {
    for (const [key, ramp] of Object.entries(set)) {
        const entry = pack(fromExpression(ramp.colors), { n: ramp.name, d: ramp.continuous === false ? 1 : 0, a: ramp.author || CATEGORY[category].author, l: ramp.license || CATEGORY[category].license }, ramp.continuous === false);
        add(category + '/' + key, entry, CATEGORY[category].source);
    }
}
const views = literal(read('cpt-city/cpt-city-views.ts'), 'cpt_city_views');
for (const [category] of TABS) {
    if (!views[category]) continue;
    const list = [];
    for (const item of views[category]) {
        const open = item.distribute === 'yes' && OPEN.includes(item.license);
        if (!open) {
            const why = item.distribute !== 'yes' ? 'distribute=' + item.distribute : 'licence ' + item.license;
            skipped[why] = (skipped[why] || 0) + 1;
            continue;
        }
        const parsed = parseCpt(item.content);
        if (!parsed) {
            skipped['unreadable'] = (skipped['unreadable'] || 0) + 1;
            continue;
        }
        list.push({ item, parsed });
    }
    // lib/color-ramps.ts cptToObject: continuous first, then by name.
    list.sort((a, b) => (a.parsed.discrete !== b.parsed.discrete ? (a.parsed.discrete ? 1 : -1) : a.item.name.toLowerCase().localeCompare(b.item.name.toLowerCase())));
    for (const { item, parsed } of list) {
        const entry = pack(parsed.stops, { n: item.name, d: parsed.discrete ? 1 : 0, a: item.author || 'cpt-city', l: item.license }, parsed.discrete);
        add(category + '/' + item.name.toLowerCase(), entry, 'cpt-city ' + item.path);
    }
}

const counts = Object.fromEntries(TABS.map(([id]) => [id, Object.keys(ramps).filter((k) => k.startsWith(id + '/')).length]));
const body = [
    '/* Color ramps for the Options section (js/terrain-options.js).',
    ' * GENERATED by tools/build-ramp-library.mjs from Iconem/terrain-viewer (MIT):',
    ' * the classic set, the CET and SDR++ colormaps, and the cpt-city palettes that',
    ' * carry an open licence and cpt-city\'s distribute=yes. See',
    ' * js/vendor/terrain-ramps-NOTICE.txt for every ramp\'s author and licence.',
    ' * s = stops as normalised position / colour pairs over the ramp\'s own lo..hi',
    ' * domain; d = 1 for stepped ramps. */',
    '(function (root) {',
    "    'use strict';",
    '    var library = {',
    '        categories: ' + JSON.stringify(TABS) + ',',
    '        ramps: ' + JSON.stringify(ramps) + '',
    '    };',
    '    root.DETECTLAB_RAMP_LIBRARY = library;',
    "    if (typeof module !== 'undefined' && module.exports) module.exports = library;",
    "})(typeof window !== 'undefined' ? window : globalThis);",
    ''
].join('\n');
fs.writeFileSync(path.join(root, 'js/terrain-ramps-library.js'), body);

const lines = [
    'Color ramps in js/terrain-ramps-library.js',
    '===========================================',
    '',
    'Generated by tools/build-ramp-library.mjs from the color ramp library of',
    'Iconem/terrain-viewer (https://github.com/Iconem/terrain-viewer, MIT,',
    'Copyright 2025 Iconem). Each ramp keeps the author and licence recorded there.',
    '',
    '- classic/*  the reference application\'s own hand-curated ramps, including',
    '  its slope-class bands and diverging ramps after ColorBrewer (Cynthia Brewer).',
    '- cet/*      Peter Kovesi\'s perceptually-uniform colormaps, CC BY 4.0, as',
    '  distributed by colorcet (github.com/holoviz/colorcet).',
    '- sdr/*      colormaps of SDRPlusPlus Community Edition, GPL-3.0, with the',
    '  per-ramp author recorded in the source JSON.',
    '- topqgs/*, topo/*, temp/*, topobath/*   cpt-city palettes (cpt-city Charles',
    '  Karney, http://seaviewsensing.com/pub/cpt-city/). Only palettes tagged with an',
    '  open licence (gpl, gplv2, gpl3, cc3, cc4, mit, apache) and distribute=yes were',
    '  copied; the licence codes are cpt-city\'s own.',
    '',
    'ramp id | name | author | licence | source',
    '--- | --- | --- | --- | ---'
];
for (const r of notice) lines.push([r.id, r.name, r.author, r.license, r.source].join(' | '));
fs.writeFileSync(path.join(root, 'js/vendor/terrain-ramps-NOTICE.txt'), lines.join('\n') + '\n');

console.log('js/terrain-ramps-library.js:', Object.keys(ramps).length, 'ramps', JSON.stringify(counts), (body.length / 1024).toFixed(1) + ' kB');
console.log('left out of the cpt-city tabs:', JSON.stringify(skipped));
