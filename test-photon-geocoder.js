/* Photon place search in the LIDAR Scanner (v503) — the terrain-viewer
 * recipe (Iconem's terrain-viewer, MIT): Photon (photon.komoot.io) for
 * place names, a local parser for typed coordinates, Photon /reverse
 * for the "Country - Region" status label, Ctrl/Cmd+K to focus.
 * js/photon-geocoder.js is probed with a stubbed fetch; the scanner
 * wiring (input, dropdown, drawSelection on pick, precache) is pinned. */
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname);
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const P = require('./js/photon-geocoder.js');

/* ── 1. forward search (Photon /api/) ────────────────────────────────── */
(async () => {
    let seenUrl = null;
    const fakeFetch = async (url) => {
        seenUrl = url;
        return {
            json: async () => ({
                features: [
                    { geometry: { coordinates: [25.6089, 45.6506] }, properties: { name: 'Brașov', city: 'Brașov', state: 'Brașov', country: 'România', countrycode: 'ro' } },
                    { geometry: { coordinates: [25.0, 44.0] }, properties: { name: 'OnlyName' } },
                    { geometry: { coordinates: ['bad', null] }, properties: { name: 'Broken' } }
                ]
            })
        };
    };
    const res = await P.search('Brașov & co', { fetch: fakeFetch });
    assert.equal(seenUrl, 'https://photon.komoot.io/api/?limit=5&q=Bra%C8%99ov%20%26%20co',
        'forward search hits Photon /api/ with limit=5 and an encoded query (got ' + seenUrl + ')');
    assert.equal(res.length, 2, 'the malformed feature is skipped');
    assert.equal(res[0].label, 'Brașov, Brașov, Brașov, România', 'label joins name, city, state, country');
    assert.equal(res[0].lat, 45.6506, 'lat comes from coordinates[1]');
    assert.equal(res[0].lng, 25.6089, 'lng comes from coordinates[0]');
    assert.equal(res[1].label, 'OnlyName', 'a name-only feature labels itself');
    assert.equal(res[0].countryCode, 'RO', 'the ISO code is normalised off countrycode');
    assert.equal(res[1].countryCode, '', 'a feature without countrycode carries no code');
    assert.deepEqual(await P.search('   ', { fetch: fakeFetch }), [], 'blank query never fetches');
    assert.deepEqual(await P.search('x', { fetch: async () => { throw new Error('down'); } }), [],
        'a network failure resolves to no results, not a rejection');
    assert.deepEqual(await P.search('x', { fetch: undefined }), [], 'no fetch implementation → no results');
    console.log('  ✓ forward search: Photon URL, label joining, malformed rows skipped, failures fail soft');

    /* ── 1b. result country helpers (v508 search-country switch) ─────── */
    assert.equal(P.countryCodeOf(res[0]), 'RO', 'countryCodeOf reads the search countryCode');
    assert.equal(P.countryCodeOf({ properties: { countrycode: 'de' } }), 'DE',
        'countryCodeOf falls back to the raw Photon property');
    assert.equal(P.countryCodeOf(P.parseCoordinates('45.5, 25.3')[0]), '',
        'typed coordinates carry no country — the reverse lookup decides');
    assert.equal(P.countryCodeOf(null), '', 'countryCodeOf tolerates a missing result');
    const revCountry = (props) => async () => ({ json: async () => ({ features: [{ properties: props }] }) });
    assert.equal(await P.reverseCountryCode(45.65, 25.6, { fetch: revCountry({ countrycode: 'ro' }) }), 'RO',
        'the reverse lookup yields the ISO code, upper-cased');
    assert.equal(await P.reverseCountryCode(45.65, 25.6, { fetch: revCountry({}) }), '',
        'a reverse answer without a code yields empty');
    assert.equal(await P.reverseCountryCode(45.65, 25.6, { fetch: async () => { throw new Error('down'); } }), '',
        'a failed reverse lookup resolves empty, never rejects');
    assert.equal(await P.reverseCountryCode(NaN, 25.6, { fetch: revCountry({ countrycode: 'RO' }) }), '',
        'non-finite coordinates never fetch');
    console.log('  ✓ country helpers: countryCodeOf + reverseCountryCode');

    /* ── 2. reverse label (Photon /reverse) ──────────────────────────── */
    const revFetch = (props) => async (url) => {
        assert.ok(url.startsWith('https://photon.komoot.io/reverse?lat=45.65&lon=25.6'),
            'reverse hits Photon /reverse (got ' + url + ')');
        return { json: async () => ({ features: [{ properties: props }] }) };
    };
    assert.equal(await P.reverseLabel(45.65, 25.6, { fetch: revFetch({ city: 'Brașov', state: 'Transilvania', country: 'România' }) }),
        'România - Brașov', 'city wins over state');
    assert.equal(await P.reverseLabel(45.65, 25.6, { fetch: revFetch({ name: 'Brașov', state: 'Brașov', country: 'România' }) }),
        'România - Brașov', 'a city-level feature falls back to name before state');
    assert.equal(await P.reverseLabel(45.65, 25.6, { fetch: revFetch({ state: 'Bavaria', country: 'Deutschland' }) }),
        'Deutschland - Bavaria', 'state fallback');
    assert.equal(await P.reverseLabel(45.65, 25.6, { fetch: revFetch({ country: 'România' }) }),
        'România', 'country alone');
    assert.equal(await P.reverseLabel(45.65, 25.6, { fetch: async () => { throw new Error('down'); } }),
        null, 'a failed reverse lookup returns null');
    console.log('  ✓ reverse label: city > name > state preference, null on failure');

    /* ── 3. typed coordinates (local parser) ─────────────────────────── */
    const labels = (q) => P.parseCoordinates(q).map((r) => r.label);
    assert.deepEqual(labels('45.5, 25.3'), ['45.5°N 25.3°E', '25.3°N 45.5°E'],
        'ambiguous pair offers lat-first, then swapped');
    assert.deepEqual(labels('120.5, 45.0'), ['45°N 120.5°E'],
        'a value outside ±90 can only be longitude');
    assert.deepEqual(labels('45.5°N, 25.3°E'), ['45.5°N 25.3°E'], 'hemisphere letters pin the order');
    assert.deepEqual(labels('33.8568°S 151.2153°E'), ['33.8568°S 151.2153°E'], 'S/W force negative signs');
    assert.deepEqual(labels('25.3°E, 45.5°N'), ['45.5°N 25.3°E'], 'lng-first typed order is honoured');
    const dms = P.parseCoordinates('35°47\'58.86"N 36°47\'54.61"E');
    assert.equal(dms.length, 1, 'DMS parses to one result');
    assert.ok(Math.abs(dms[0].lat - 35.799683) < 1e-6 && Math.abs(dms[0].lng - 36.798503) < 1e-6,
        'DMS converts to decimal degrees (got ' + dms[0].lat + ', ' + dms[0].lng + ')');
    assert.deepEqual(labels('x: 25.3 y: 45.5'), ['45.5°N 25.3°E'], 'ESRI-style x:/y: labels pin the axes');
    assert.deepEqual(labels('45,5 25,3'), ['45.5°N 25.3°E', '25.3°N 45.5°E'], 'comma decimals parse (European style)');
    assert.deepEqual(P.parseCoordinates('Brașov, România'), [], 'place names never parse as coordinates');
    assert.deepEqual(P.parseCoordinates('45.5'), [], 'a single number is not a coordinate pair');
    assert.deepEqual(P.parseCoordinates('999, 999'), [], 'out-of-range pairs are rejected');
    assert.equal(P.formatLatLng(-33.8568, -151.2153), '33.8568°S 151.2153°W', 'formatLatLng marks S/W');
    console.log('  ✓ coordinates: DD/DMS/hemisphere/x-y/comma-decimal, ambiguous pairs offered both ways');

    /* ── 4. scanner wiring ───────────────────────────────────────────── */
    const html = read('index.html');
    const sw = read('sw.js');
    const scanner = read('js/lidar-scanner.js');
    assert.ok(html.includes('id="lidarScannerPlace"'), 'the scanner row has the place-search input');
    assert.ok(html.includes('id="lidarScannerPlaceResults"'), 'the results dropdown exists');
    assert.ok(html.includes('Photon/OSM'), 'the input is labelled with its OSM/Photon source');
    const at = (n) => html.indexOf('src="' + n);
    assert.ok(at('js/photon-geocoder.js') < at('js/lidar-scanner.js'), 'the Photon module loads before the scanner');
    assert.ok(html.includes('js/photon-geocoder.js?v=20261224-search-country-switch'), 'index.html tags the Photon module');
    assert.ok(sw.includes("'js/photon-geocoder.js?v=20261224-search-country-switch'"), 'sw.js precaches the Photon module');
    assert.ok(scanner.includes('DetectLabPhoton'), 'the scanner drives the Photon module');
    assert.ok(scanner.includes('drawSelection(ll)'), 'picking a result lands through drawSelection (Scan-ready point)');
    assert.ok(scanner.includes('selectCountryForSearch(countryCode)'),
        'the scanner switches country before flying to a result abroad');
    assert.ok(scanner.includes("toLowerCase() !== 'k'"), 'Ctrl/Cmd+K focuses the search (terrain-viewer parity)');
    assert.ok(scanner.includes('reverseLabel'), 'picked points get the Photon reverse label');
    const cache = Number((sw.match(/const CACHE_NAME = 'detectlab-v(\d+)-/) || [])[1] || 0);
    assert.ok(cache >= 503, 'the service-worker shell is bumped (v' + cache + ')');
    console.log('  ✓ wiring: input + dropdown in the row, module order, precache, Ctrl+K, reverse label');

    console.log('\nAll Photon geocoder checks passed.');
})().catch((err) => { console.error(err); process.exit(1); });
