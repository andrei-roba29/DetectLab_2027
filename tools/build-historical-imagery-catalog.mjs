#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   DetectLab — build data/historical-imagery-catalog.js
   ────────────────────────────────────────────────────────────────────────
   The "Historical images" year bar (js/historical-imagery.js) lists the
   sources of Iconem's terrain-viewer timeline root "Mapping agencies national
   catalogs":

       lib/timeline-catalogs.ts   cat-ign, cat-swissimage, cat-swiss-maps,
                                  cat-kartverket (code, ported by hand)
       lib/national-historical.ts NATIONAL_SOURCES — one source per mapping
                                  agency, one layer per flight year / period

   This script turns the second list into a compact, static catalog: the
   sources whose layers are written out or generated upstream (about seventy
   agencies, ~1,500 dated layers) keep every layer; the four rule-based global
   series (Google Earth Timelapse, Planetary Computer Landsat / Sentinel-2,
   NASA MERRA-2) are emitted as descriptors, because their layers are a
   function of today's date and are produced at runtime.

   Usage (Node 22+, which runs the upstream TypeScript as it is):

       git clone https://github.com/jo-chemla/terrain-viewer /tmp/terrain-viewer
       node tools/build-historical-imagery-catalog.mjs --from /tmp/terrain-viewer

   Options:
       --from <dir>   a checkout of jo-chemla/terrain-viewer (required)
       --sha <sha>    the commit the checkout is at, recorded in the output
       --out <file>   default data/historical-imagery-catalog.js

   Nothing is downloaded: the upstream files are read from the checkout, so a
   rebuild is reproducible and offline. The output carries its provenance.
   ════════════════════════════════════════════════════════════════════════ */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? null : args[i + 1]; };
const from = opt('--from');
if (!from) {
    console.error('usage: node tools/build-historical-imagery-catalog.mjs --from <terrain-viewer checkout> [--sha <commit>] [--out <file>]');
    process.exit(2);
}
const root = resolve(from);
const outFile = resolve(opt('--out') || 'data/historical-imagery-catalog.js');
const sha = opt('--sha') || '';

/* The rule-based series: their layers are generated at runtime, so only the
   parameters travel. The ids are upstream's. */
const SERIES = {
    'cat-nat-gtimelapse': { kind: 'timelapse' },
    'cat-nat-mspc-landsat': { kind: 'pc', collection: 'landsat-c2-l2', granularity: 'quarter', startYear: 1982 },
    'cat-nat-mspc-s2': { kind: 'pc', collection: 'sentinel-2-l2a', granularity: 'month', startYear: 2016 },
};
const isMerra2 = (id) => id.startsWith('cat-nat-merra2-');

const mod = await import(pathToFileURL(join(root, 'lib/national-historical.ts')).href);
const pc = await import(pathToFileURL(join(root, 'lib/pc-mosaic.ts')).href);
const gt = await import(pathToFileURL(join(root, 'lib/google-timelapse.ts')).href);
const layersJson = JSON.parse(readFileSync(join(root, 'lib/national-historical-layers.json'), 'utf8'));
const merra2 = new Map((mod.MERRA2_LAYERS || []).map((m) => [m.id, m]));

/** The longest prefix and suffix every URL of a list shares. */
function commonAffixes(urls) {
    if (urls.length < 2) return ['', ''];
    let pre = urls[0];
    let suf = urls[0];
    for (const u of urls.slice(1)) {
        let i = 0;
        while (i < pre.length && i < u.length && pre[i] === u[i]) i += 1;
        pre = pre.slice(0, i);
        let j = 0;
        while (j < suf.length && j < u.length && suf[suf.length - 1 - j] === u[u.length - 1 - j]) j += 1;
        suf = suf.slice(suf.length - j);
    }
    // Never let the two overlap on the shortest URL.
    const shortest = Math.min(...urls.map((u) => u.length));
    if (pre.length + suf.length > shortest) {
        const keep = Math.floor(shortest / 2);
        pre = pre.slice(0, keep);
        suf = suf.slice(suf.length - keep);
    }
    return [pre, suf];
}

/** What a source's `dates(lng, lat)` asks the agency's flight index for. */
async function flightIndex(src) {
    if (typeof src.dates !== 'function') return undefined;
    let asked = '';
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url) => { asked = String(url); return { ok: true, text: async () => '' }; };
    try { await src.dates(7, 47); } finally { globalThis.fetch = realFetch; }
    const u = new URL(asked);
    return {
        kind: src.id.replace(/^cat-nat-/, ''),
        base: u.origin + u.pathname,
        layers: (u.searchParams.get('LAYERS') || '').split(',').filter(Boolean),
    };
}

const meta = (src) => {
    const entry = {
        id: src.id,
        label: src.label,
        short: src.short,
        region: String(src.group || '').replace(/^Historical · /, ''),
        bbox: src.bbox,
        note: src.note,
        infoUrl: src.infoUrl,
        licence: src.licence,
    };
    if (src.attribution) entry.attribution = src.attribution;
    if (src.licenceUrl) entry.licenceUrl = src.licenceUrl;
    if (src.resClass) entry.resClass = src.resClass;
    if (src.complete) entry.complete = true;
    return entry;
};

const sources = [];
let layerCount = 0;
for (const src of mod.NATIONAL_SOURCES) {
    const entry = meta(src);
    if (SERIES[src.id] || isMerra2(src.id)) {
        const s = SERIES[src.id];
        if (s) {
            entry.kind = s.kind;
            if (s.kind === 'pc') {
                const spec = pc.PC_COLLECTIONS[s.collection];
                if (!spec) throw new Error('unknown Planetary Computer collection ' + s.collection);
                entry.collection = s.collection;
                entry.granularity = s.granularity;
                entry.startYear = s.startYear;
                entry.minzoom = spec.minzoom;
                entry.maxzoom = spec.maxzoom;
                entry.render = spec.render;
            } else {
                entry.firstYear = gt.TIMELAPSE_FIRST_YEAR;
                entry.lastYear = gt.TIMELAPSE_LAST_YEAR;
                entry.maxzoom = gt.TIMELAPSE_MAXZOOM;
            }
        } else {
            const m = merra2.get(src.id);
            if (!m) throw new Error('unknown MERRA-2 source ' + src.id);
            entry.kind = 'merra2';
            entry.layer = m.layer;
            entry.maxzoom = 6;
            if (m.gaps && m.gaps.length) entry.gaps = m.gaps;
        }
        sources.push(entry);
        continue;
    }
    // The generated sources' layers live in the JSON (the upstream loader is a
    // bundler-only dynamic import); the written-out ones are on the source.
    const layers = src.lazy ? (layersJson[src.id] || []) : src.layers;
    if (!layers.length) throw new Error('no layers for ' + src.id);
    const [pre, suf] = commonAffixes(layers.map((l) => l.url));
    const fi = await flightIndex(src);
    if (fi) entry.fi = fi;
    if (pre) entry.pre = pre;
    if (suf) entry.suf = suf;
    entry.layers = layers.map((l) => {
        if (!l.url.startsWith(pre) || !l.url.endsWith(suf) || l.url.length < pre.length + suf.length) {
            throw new Error('affix mismatch ' + src.id + ' ' + l.key);
        }
        const row = [
            l.key,
            l.year,
            l.endYear || 0,
            l.label,
            l.url.slice(pre.length, l.url.length - suf.length),
            l.type === 'wms' ? 1 : 0,
            l.maxzoom || 0,
            l.minzoom || 0,
            l.tileSize || 0,
        ];
        if (l.bbox) row.push(l.bbox);
        return row;
    });
    // Every URL must come back exactly from pre + middle + suf.
    layers.forEach((l, i) => {
        if (pre + entry.layers[i][4] + suf !== l.url) throw new Error('URL round-trip failed for ' + src.id + ' ' + l.key);
    });
    layerCount += layers.length;
    sources.push(entry);
}

const catalog = {
    source: 'https://github.com/jo-chemla/terrain-viewer',
    group: 'Mapping agencies national catalogs',
    commit: sha,
    generated: new Date().toISOString().slice(0, 10),
    layerFields: ['key', 'year', 'endYear', 'label', 'urlMiddle', 'wms', 'maxzoom', 'minzoom', 'tileSize', 'bbox?'],
    sources,
};

const header = `/* ════════════════════════════════════════════════════════════════════════
   DetectLab — historical imagery catalog (GENERATED, do not edit)
   ────────────────────────────────────────────────────────────────────────
   The sources of Iconem's terrain-viewer timeline root "Mapping agencies
   national catalogs" (lib/national-historical.ts): one source per mapping
   agency, one layer per flight year or period. The year bar of
   js/historical-imagery.js lists the layers that cover the map centre.

   Upstream   ${catalog.source}
   Commit     ${sha || '(not recorded)'}
   Group      ${catalog.group}
   Generated  ${catalog.generated} by tools/build-historical-imagery-catalog.mjs

   A source's layers are rows of
       [key, year, endYear, label, urlMiddle, wms, maxzoom, minzoom, tileSize, bbox?]
   and a layer's URL is  pre + urlMiddle + suf  ({z}/{x}/{y} or
   {bbox-epsg-3857} templates, exactly as upstream). Sources with a \`kind\`
   are rule-based series (Google Earth Timelapse, Planetary Computer, NASA
   MERRA-2): their layers are produced at runtime from today's date.
   ════════════════════════════════════════════════════════════════════════ */
`;
const body = `(function (root) {
    'use strict';
    var CATALOG = ${JSON.stringify(catalog)};
    if (root) root.DETECTLAB_HISTORICAL_IMAGERY = CATALOG;
    if (typeof module === 'object' && module.exports) module.exports = CATALOG;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
`;
writeFileSync(outFile, header + body);

const kinds = {};
for (const s of sources) if (s.kind) kinds[s.kind] = (kinds[s.kind] || 0) + 1;
console.log(`wrote ${outFile}`);
console.log(`sources: ${sources.length} (${sources.length - Object.values(kinds).reduce((a, b) => a + b, 0)} with layers, ` +
    Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ') + `)`);
console.log(`layers: ${layerCount}`);
console.log(`bytes: ${Buffer.byteLength(header + body)}`);
