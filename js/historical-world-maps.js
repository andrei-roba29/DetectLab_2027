/* ============================================================================
 * historical-world-maps.js — the 171 PMTiles historical archives
 * ----------------------------------------------------------------------------
 * The catalogue itself (ids, archive URLs, extents, zoom windows and the
 * country list of every map) is DEFINED ONCE in js/layer-registry.js
 * (`premium.hist-*`, see HIST_WORLD_MAPS.md there). This module is only the
 * panel view built on top of it — the same split js/historical-eu-maps.js
 * keeps for CENAGIS:
 *
 *   • the rows are rendered at runtime inside #histPremiumSubLayers, grouped
 *     by region heading, with a search field on top filtering by map name;
 *   • a row's switch/slider call the generic PMTiles reader
 *     (js/historical-pmtiles.js) — one wrapped toggle for the whole
 *     catalogue instead of 171 globals;
 *   • the country filter (js/map-app.js filterLayersForCountry) and the
 *     viewport pass (checkLayerVisibility) call filterForCountry /
 *     viewportPass here, exactly like the CENAGIS catalogue;
 *   • no attribution anywhere: the registry carries none by request, and
 *     nothing here reads an archive's embedded metadata.
 *
 * Availability is the registry's curated country list per map — the picker
 * polygons intersecting the map's real extent (test-historical-world-maps.js
 * recomputes them from the atlas). A map whose extent meets no selectable
 * country has an empty list and is offered only while no country is locked.
 *
 * Exposes window.DetectLabHistWorldMaps:
 *   .VERSION .MAPS .ids() .byId(id) .countries(id) .availableFor(id, iso)
 *   .toggleMap(id, on) .setMapOpacity(id, value) .toggleAll(on)
 *   .filterForCountry(iso, bounds) .hasAvailableMaps() .viewportPass(...)
 *   .applySearch(query) .showMapInfo(id) .renderUi() .init()
 * ========================================================================== */
(function (root) {
    'use strict';

    var VERSION = '2026-12-23-hist-world-maps-v1';

    var REGISTRY = root.DetectLabLayers;
    if (!REGISTRY || typeof REGISTRY.get !== 'function') {
        console.error('[HistWorld] js/layer-registry.js must load before js/historical-world-maps.js');
        return;
    }

    /* Region headings (ro/en), keyed by the registry definitions' `region`.
     * The keys come from the slug prefixes, with the two Moscow spellings
     * (moscow_* / moskva_*) merged into one region. */
    var REGION_LABELS = {
        america:     { ro: 'America', en: 'America' },
        asia:        { ro: 'Asia Centrală', en: 'Central Asia' },
        astrahan:    { ro: 'Astrahan', en: 'Astrakhan' },
        chita:       { ro: 'Cita', en: 'Chita' },
        ekaterinburg: { ro: 'Ekaterinburg', en: 'Yekaterinburg' },
        europe:      { ro: 'Europa', en: 'Europe' },
        moscow:      { ro: 'Regiunea Moscova', en: 'Moscow region' },
        irkutsk:     { ro: 'Irkutsk', en: 'Irkutsk' },
        ivanovo:     { ro: 'Ivanovo', en: 'Ivanovo' },
        kaluga:      { ro: 'Kaluga', en: 'Kaluga' },
        kareliya:    { ro: 'Karelia', en: 'Karelia' },
        kazakhstan:  { ro: 'Kazahstan', en: 'Kazakhstan' },
        kazan:       { ro: 'Kazan', en: 'Kazan' },
        kostroma:    { ro: 'Kostroma', en: 'Kostroma' },
        krasnoyarsk: { ro: 'Krasnoiarsk', en: 'Krasnoyarsk' },
        crimea:      { ro: 'Crimeea', en: 'Crimea' },
        nn:          { ro: 'Nijni Novgorod', en: 'Nizhny Novgorod' },
        novosibirsk: { ro: 'Novosibirsk', en: 'Novosibirsk' },
        orenburg:    { ro: 'Orenburg', en: 'Orenburg' },
        penza:       { ro: 'Penza', en: 'Penza' },
        baltic:      { ro: 'Țările baltice', en: 'Baltic states' },
        ryazan:      { ro: 'Riazan', en: 'Ryazan' },
        samara:      { ro: 'Samara', en: 'Samara' },
        saratov:     { ro: 'Saratov', en: 'Saratov' },
        smolensk:    { ro: 'Smolensk', en: 'Smolensk' },
        tomsk:       { ro: 'Tomsk', en: 'Tomsk' },
        tver:        { ro: 'Tver', en: 'Tver' },
        vladimir:    { ro: 'Vladimir', en: 'Vladimir' }
    };

    function safe(slug) { return String(slug).replace(/[^A-Za-z0-9_-]/g, '_'); }
    function rowIdOf(def) { return 'histWorldRow_' + safe(def.slug); }
    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function normalize(value) {
        return String(value == null ? '' : value).toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    }

    function getLang() {
        try {
            var docLang = root.document && root.document.documentElement && root.document.documentElement.lang;
            if (docLang === 'ro') return 'ro';
            if (docLang === 'en') return 'en';
            if (typeof root._currentLang === 'function') {
                var current = root._currentLang();
                if (current && String(current).toLowerCase().indexOf('ro') === 0) return 'ro';
            }
        } catch (e) { /* Romanian is the default */ }
        return 'ro';
    }
    function regionLabel(key) {
        var labels = REGION_LABELS[key] || { ro: key, en: key };
        return getLang() === 'ro' ? labels.ro : labels.en;
    }
    function titleOf(def) {
        var t = def && def.title;
        if (!t) return def && def.id;
        if (typeof t === 'string') return t;
        var lang = getLang();
        return t[lang] || t.en || t.ro || def.id;
    }
    function yearOf(def) {
        var tokens = String(def.mapName || '').split('-');
        for (var i = tokens.length - 1; i >= 0; i--) {
            if (/^(18|19|20)\d\d$/.test(tokens[i])) return tokens[i];
        }
        return '';
    }

    /* The catalogue snapshot: every premium.hist-* definition, in registry
     * (list) order — which is the order the publisher listed the archives. */
    var MAPS = [];
    try {
        (REGISTRY.list ? REGISTRY.list() : []).forEach(function (def) {
            if (def && def.id && def.id.indexOf('premium.hist-') === 0) MAPS.push(def);
        });
    } catch (e) { MAPS = []; }
    var BY_ID = Object.create(null);
    MAPS.forEach(function (def) { BY_ID[def.id] = def; });

    function pmtiles() {
        var pm = root.DetectLabHistPmtiles;
        return pm && typeof pm.toggle === 'function' ? pm : null;
    }

    var _selectedIso = null;
    var _selectedBounds = null;
    var _searchQuery = '';
    var _availableMapCount = 0;

    function countries(id) {
        var pm = pmtiles();
        if (pm && typeof pm.countries === 'function') return pm.countries(id);
        var def = BY_ID[id];
        return (def && Array.isArray(def.countries) ? def.countries : []).slice();
    }

    function availableFor(id, iso) {
        var code = String(iso || '').toUpperCase();
        if (!code || code === 'ALL') return true;
        return countries(id).indexOf(code) !== -1;
    }

    function toggleMap(id, on) {
        var pm = pmtiles();
        if (pm) { pm.toggle(id, on); return; }
        var def = BY_ID[id];
        var cb = def && def.ui && def.ui.toggle ? root.document.getElementById(def.ui.toggle) : null;
        if (cb) cb.checked = !!on;
    }

    function setMapOpacity(id, value) {
        var pm = pmtiles();
        if (pm && typeof pm.setOpacity === 'function') pm.setOpacity(id, value);
    }

    /* The premium group's master switch: OFF clears every sheet of this
     * catalogue (and its switch); ON only arms the master, like the other
     * sublayers — it never turns sheets on by itself. Sheets that are off
     * are not instantiated just to be turned off again. */
    function toggleAll(on) {
        if (on) return;
        var pm = pmtiles();
        MAPS.forEach(function (def) {
            var cb = def.ui && def.ui.toggle ? root.document.getElementById(def.ui.toggle) : null;
            var isOn = !!(pm && typeof pm.isOn === 'function' && pm.isOn(def.id));
            if (isOn) toggleMap(def.id, false);
            if (cb) cb.checked = false;
        });
    }

    function rows() {
        return Array.prototype.slice.call(root.document.querySelectorAll('.hist-world-map-row'));
    }

    /* A region heading stays only while at least one of its rows is visible
     * under the country filter, the viewport pass and the search alike. */
    function refreshHeadings() {
        var all = rows();
        var heads = root.document.querySelectorAll('[data-region-heading]');
        Array.prototype.forEach.call(heads, function (head) {
            var key = head.getAttribute('data-region-heading');
            var visible = all.some(function (row) {
                return row.getAttribute('data-region') === key &&
                    !row.classList.contains('country-layer-unavailable') &&
                    !row.classList.contains('viewport-layer-unavailable') &&
                    !row.classList.contains('hist-world-search-hidden');
            });
            head.classList.toggle('hist-world-search-hidden', !visible);
        });
        var noMatches = root.document.getElementById('histWorldNoMatches');
        if (noMatches) {
            var anyText = !_searchQuery || all.some(function (row) {
                return !row.classList.contains('hist-world-search-hidden');
            });
            noMatches.style.display = anyText ? 'none' : 'block';
        }
    }

    function applySearch(query) {
        _searchQuery = normalize(query == null ? '' : query).trim();
        rows().forEach(function (row) {
            var hay = row.getAttribute('data-search') || '';
            row.classList.toggle('hist-world-search-hidden', !!_searchQuery && hay.indexOf(_searchQuery) === -1);
        });
        refreshHeadings();
        return _searchQuery;
    }

    function filterForCountry(iso, bounds) {
        var code = iso && String(iso).toUpperCase() !== 'ALL' ? String(iso).toUpperCase() : null;
        _selectedIso = code;
        _selectedBounds = bounds || null;
        var count = 0;
        rows().forEach(function (row) {
            var id = row.getAttribute('data-map-id');
            var isAvailable = !code || availableFor(id, code);
            row.classList.toggle('country-layer-unavailable', !isAvailable);
            row.setAttribute('aria-hidden', isAvailable ? 'false' : 'true');
            row.style.display = isAvailable ? '' : 'none';
            if (isAvailable) count++;
        });
        _availableMapCount = count;
        var status = root.document.getElementById('histWorldFilterStatus');
        if (status) {
            var lang = getLang();
            if (code) {
                var name = root._detectlabSelectedCountryName || code;
                status.textContent = lang === 'ro'
                    ? count + ' hărți istorice pentru ' + name + '.'
                    : count + ' historical maps for ' + name + '.';
            } else {
                status.textContent = lang === 'ro'
                    ? 'Selectează o țară pe glob pentru a vedea hărțile care o intersectează.'
                    : 'Choose a country on the globe to see maps that overlap it.';
            }
        }
        refreshHeadings();
        return count;
    }

    function hasAvailableMaps() { return _availableMapCount > 0; }

    /* Plain-array bounds helpers, used when map-app.js does not lend itsown
     * (the same tolerant reading of LatLngBounds-like objects). */
    function edge(b, name) {
        if (!b) return NaN;
        var fn = 'get' + name.charAt(0).toUpperCase() + name.slice(1);
        if (typeof b[fn] === 'function') return Number(b[fn]());
        if (typeof b[name] === 'number') return b[name];
        if (Array.isArray(b) && b.length === 2) {          /* [[S,W],[N,E]] */
            return Number(name === 'west' || name === 'south'
                ? b[name === 'west' ? 0 : 0][name === 'west' ? 1 : 0]
                : b[1][name === 'east' ? 1 : 0]);
        }
        return NaN;
    }
    function localIntersects(a, b) {
        var aw = edge(a, 'west'), ae = edge(a, 'east'), as = edge(a, 'south'), an = edge(a, 'north');
        var bw = edge(b, 'west'), be = edge(b, 'east'), bs = edge(b, 'south'), bn = edge(b, 'north');
        if (![aw, ae, as, an, bw, be, bs, bn].every(isFinite)) return false;
        return aw <= be && bw <= ae && as <= bn && bs <= an;
    }

    /* The viewport pass, lent map-app.js's row marking (checkLayerVisibility
     * in js/map-app.js calls this next to the CENAGIS loop). `helpers` is
     * { toBounds, isIntersecting, setAvailable } from that closure; without
     * it the plain-array reading above is used. Returns the visible count. */
    function viewportPass(mapBounds, helpers) {
        var doc = root.document;
        var count = 0;
        MAPS.forEach(function (def) {
            var row = doc.getElementById(rowIdOf(def));
            if (!row || !def.bounds) return;
            var available = helpers
                ? helpers.isIntersecting(mapBounds, helpers.toBounds(def.bounds))
                : localIntersects(mapBounds, def.bounds);
            if (helpers && typeof helpers.setAvailable === 'function') {
                helpers.setAvailable(row, available);
            } else {
                row.classList.toggle('viewport-layer-unavailable', !available);
                var countryUnavailable = row.classList.contains('country-layer-unavailable');
                row.setAttribute('aria-hidden', available && !countryUnavailable ? 'false' : 'true');
            }
            if (available) count++;
        });
        refreshHeadings();
        return count;
    }

    function showMapInfo(id) {
        var def = BY_ID[id];
        if (!def) return;
        var title = titleOf(def);
        var year = yearOf(def);
        var desc = regionLabel(def.region) + (year ? ' · ' + year : '');
        if (typeof root.showLayerInfo === 'function') root.showLayerInfo(title, desc);
        else if (typeof root.alert === 'function') root.alert(title + '\n' + desc);
    }

    function renderUi() {
        var container = root.document.getElementById('histWorldMapsSection');
        if (!container) return;
        var lang = getLang();
        var ro = lang === 'ro';
        var html = [];
        html.push('<div style="margin-bottom:6px;">');
        html.push('  <input id="histWorldSearch" type="search" autocomplete="off" ' +
            'placeholder="' + (ro ? 'Caută o hartă după nume…' : 'Search maps by name…') + '" ' +
            'aria-label="' + (ro ? 'Caută hărți istorice' : 'Search historical maps') + '" ' +
            'style="width:100%;box-sizing:border-box;background:rgba(0,0,0,0.22);border:1px solid rgba(255,255,255,0.10);border-radius:5px;color:#f5f0eb;padding:6px 8px;font-size:0.74rem;">');
        html.push('</div>');
        html.push('<div id="histWorldFilterStatus" aria-live="polite" style="font-size:0.66rem;color:rgba(245,240,235,0.55);line-height:1.35;margin-bottom:6px;">' +
            (ro ? 'Selectează o țară pe glob pentru a vedea hărțile care o intersectează.'
                : 'Choose a country on the globe to see maps that overlap it.') + '</div>');
        html.push('<div id="histWorldNoMatches" style="display:none;font-size:0.68rem;color:rgba(245,240,235,0.55);margin-bottom:6px;">' +
            (ro ? 'Nicio hartă nu corespunde căutării.' : 'No map matches your search.') + '</div>');
        html.push('<div class="hist-world-map-list" style="display:flex;flex-direction:column;gap:7px;">');

        /* Group the catalogue by region (first-appearance order): registry
           order interleaves a few regions, which would repeat headings. */
        var ordered = [];
        (function () {
            var byRegion = {};
            MAPS.forEach(function (def) {
                if (!byRegion[def.region]) byRegion[def.region] = [];
                byRegion[def.region].push(def);
            });
            Object.keys(byRegion).forEach(function (region) {
                ordered = ordered.concat(byRegion[region]);
            });
        })();

        var currentRegion = null;
        ordered.forEach(function (def) {
            if (def.region !== currentRegion) {
                currentRegion = def.region;
                html.push('<div class="hist-world-region-heading" data-region-heading="' + escapeHtml(currentRegion) + '" ' +
                    'style="font-size:0.66rem;letter-spacing:0.06em;text-transform:uppercase;color:rgba(245,240,235,0.55);margin-top:6px;">' +
                    escapeHtml(regionLabel(currentRegion)) + '</div>');
            }
            var ui = def.ui || {};
            var title = titleOf(def);
            var year = yearOf(def);
            var pm = pmtiles();
            var on = !!(pm && typeof pm.isOn === 'function' && pm.isOn(def.id));
            var opacity = pm && pm.status ? pm.status(def.id).opacity : null;
            var pct = Math.round((opacity == null ? (def.opacity == null ? 0.8 : def.opacity) : opacity) * 100);
            var labels = REGION_LABELS[def.region] || { ro: def.region, en: def.region };
            var hay = normalize([title, def.slug, def.mapName, labels.ro, labels.en, year].join(' '));
            html.push('<div id="' + escapeHtml(rowIdOf(def)) + '" class="hist-world-map-row dl-sublayer-row" ' +
                'data-map-id="' + escapeHtml(def.id) + '" data-region="' + escapeHtml(def.region) + '" ' +
                'data-preview-layer="' + escapeHtml(def.id) + '" data-search="' + escapeHtml(hay) + '">');
            html.push('  <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:6px;margin-bottom:4px;">');
            html.push('    <div style="min-width:0;flex:1;">');
            html.push('      <div style="font-size:0.74rem;color:#f5f0eb;font-weight:500;line-height:1.25;word-break:break-word;">' + escapeHtml(title) + '</div>');
            html.push('      <div style="font-size:0.62rem;color:rgba(245,240,235,0.6);margin-top:2px;">' +
                escapeHtml((year ? year + ' · ' : '') + 'z' + def.minZoom + '–' + def.maxNativeZoom) + '</div>');
            html.push('    </div>');
            html.push('    <label class="apm-toggle-switch" style="transform:scale(0.8);transform-origin:right top;flex-shrink:0;" title="' + escapeHtml(title) + '">');
            html.push('      <input type="checkbox" id="' + escapeHtml(ui.toggle) + '"' + (on ? ' checked' : '') +
                ' onchange="DetectLabHistWorldMaps.toggleMap(\'' + escapeHtml(def.id) + '\', this.checked)">');
            html.push('      <span class="apm-toggle-track"></span>');
            html.push('    </label>');
            html.push('  </div>');
            html.push('  <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">');
            html.push('    <span style="font-size:0.66rem;color:rgba(245,240,235,0.45);">Opacity</span>');
            html.push('    <input type="range" class="transp-slider" id="' + escapeHtml(ui.slider) + '" aria-label="' + escapeHtml(title) + '" ' +
                'min="0" max="100" value="' + pct + '" style="flex:1;height:4px;margin:0 4px;" ' +
                'oninput="DetectLabHistWorldMaps.setMapOpacity(\'' + escapeHtml(def.id) + '\', this.value)">');
            html.push('    <span style="display:flex;align-items:center;gap:4px;">');
            html.push('      <span class="pct" id="' + escapeHtml(ui.pct) + '" style="font-size:0.66rem;color:rgba(245,240,235,0.7);min-width:24px;text-align:right;">' + pct + '%</span>');
            html.push('      <button type="button" class="layer-info-btn" onclick="event.stopPropagation();DetectLabHistWorldMaps.showMapInfo(\'' + escapeHtml(def.id) + '\')" title="Layer info" style="background:none;border:none;cursor:pointer;color:rgba(200,169,110,0.8);padding:1px;"><svg width="10" height="10" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="7.5" r="1.3" fill="currentColor"/><rect x="10.8" y="10.5" width="2.4" height="7" rx="1.2" fill="currentColor"/></svg></button>');
            html.push('    </span>');
            html.push('  </div>');
            html.push('  <div class="firingplans-bg-status" id="' + escapeHtml(ui.status) + '" role="status" aria-live="polite" hidden></div>');
            html.push('</div>');
        });
        html.push('</div>');
        container.innerHTML = html.join('\n');

        var search = root.document.getElementById('histWorldSearch');
        if (search && typeof search.addEventListener === 'function') {
            search.addEventListener('input', function () { applySearch(search.value); });
            if (_searchQuery) search.value = _searchQuery;
        }
        filterForCountry(_selectedIso, _selectedBounds);
        applySearch(_searchQuery);
    }

    var api = {
        VERSION: VERSION,
        MAPS: MAPS,
        regionLabels: REGION_LABELS,
        ids: function () { return MAPS.map(function (def) { return def.id; }); },
        byId: function (id) { return BY_ID[id] || null; },
        countries: countries,
        availableFor: availableFor,
        toggleMap: toggleMap,
        setMapOpacity: setMapOpacity,
        toggleAll: toggleAll,
        filterForCountry: filterForCountry,
        filterCountry: function (iso) { return filterForCountry(iso, null); },
        hasAvailableMaps: hasAvailableMaps,
        viewportPass: viewportPass,
        applySearch: applySearch,
        showMapInfo: showMapInfo,
        renderUi: renderUi,
        init: function () {
            renderUi();
            /* map-app.js may have run the first country filter before this
             * catalogue finished rendering its rows; re-run once so the
             * premium group row is evaluated with the real matches (the
             * same recovery js/historical-eu-maps.js performs). */
            if (root._detectlabSelectedCountry && typeof root.filterLayersForCountry === 'function') {
                try { root.filterLayersForCountry(root._detectlabSelectedCountry); } catch (e) { /* the filter pass runs again on the next country event */ }
            }
            root.document.addEventListener('detectlab:langchange', function () { renderUi(); });
        }
    };

    root.DetectLabHistWorldMaps = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;

    if (root.document && root.document.readyState === 'loading') {
        root.document.addEventListener('DOMContentLoaded', function () { api.init(); });
    } else if (root.document) {
        api.init();
    }
}(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this));
