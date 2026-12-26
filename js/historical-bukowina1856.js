/* ============================================================================
 * historical-bukowina1856.js — the bukowina1856 premium sublayers' runtime
 * ----------------------------------------------------------------------------
 * Five PMTiles archives from the bukowina1856 / USV digitisation, public in
 * the Supabase bucket „Harti" under prefix „bukowina1856/" (definitions in
 * js/layer-registry.js, premium.austro-hungary-19's neighbours):
 *
 *   • FOUR raster sheets (Charta Principatelor 1864, Siebenbürgen 1859,
 *     Kummerer 1855, Mieg 1778) — read by the generic PMTiles reader
 *     (js/historical-pmtiles.js) exactly like „Austro-Ungaria sec XIX":
 *     this module does not touch them except for the country cleanup below.
 *   • ONE vector archive (Legendarium / Volkssagen, MVT source-layer
 *     `volkssagen`, 131 folklore points) — the raster reader refuses vector
 *     archives by design, so this module decodes the points with the shared
 *     reader (js/pmtiles-decode.js) into a Leaflet GeoJSON layer with
 *     legend popups. The 3D mirror drapes that GeoJSON layer as plain
 *     vector geometry, like every other GeoJSON layer in the app. Activating
 *     a sublayer never moves the camera.
 *
 * Stack order: the registry z values (841–845) sit above every other premium
 * historical pane (640–840) and above the basemap, so a bukowina1856 sheet
 * or the Legendarium points always draw over the basemap and over the
 * premium historical maps switched on underneath them.
 *
 * Country rule: a sublayer is offered only for its curated country list
 * (registry `countries`, mirrored by LAYER_COUNTRIES in js/map-app.js).
 * filterForCountry(iso) — called from map-app's filterLayersForCountry next
 * to the other catalogue filters — SWITCHES OFF (and unchecks) any of the
 * five that is on but does not belong to the newly selected country, so no
 * source or layer leaks across a country change. With no country locked
 * (global view) nothing is switched off.
 *
 * CRS: archive bounds are EPSG:4326 and the tiles are Web Mercator
 * (EPSG:3857, 256 px) — exactly what Leaflet/MapLibre expect. Nothing is
 * reprojected here, and nothing is converted to ETRS89 (4258/3035) for web
 * display; an ETRS transform belongs only to a future export/print module,
 * applied to the bounds on the fly there.
 *
 * Exposes window.DetectLabBukowina1856:
 *   .VERSION .IDS .DEF_ID .toggle(on) .setOpacity(value) .isOn()
 *   .availableFor(id, iso) .filterForCountry(iso) .popupHtml(props)
 *   .toGeoJSON(readResult)
 * ========================================================================== */
(function (root) {
    'use strict';

    var VERSION = '2026-12-26-bukowina1856-premium-v1';

    var DEF_ID = 'premium.legendarium-volkssagen';
    var RASTER_IDS = [
        'premium.charta-principatelor-1864',
        'premium.siebenburgen-1859',
        'premium.kummerer-1855',
        'premium.mieg-1778'
    ];
    var IDS = RASTER_IDS.concat([DEF_ID]);

    /* The decode reads the whole archive extent once (131 points); the tile
     * budget only picks the zoom the read happens at (the decoder lowers
     * the zoom until the bbox fits the budget). 600 tiles keeps the read at
     * z12 for this extent — fine enough that no point layer drops points. */
    var MAX_TILES = 600;

    var state = {
        layer: null,
        loaded: false,
        loading: null,
        opacity: null,
        points: 0,
        skipped: 0
    };

    function registry() {
        var r = root.DetectLabLayers;
        return r && typeof r.get === 'function' ? r : null;
    }

    function defOf(id) {
        var r = registry();
        return r ? r.get(id) : null;
    }

    function describe(error) {
        return String((error && error.message) || error || 'unknown error');
    }

    function lang() {
        try {
            if (typeof root._currentLang === 'function') {
                var current = root._currentLang();
                if (current) return String(current).toLowerCase();
            }
            var docLang = root.document && root.document.documentElement && root.document.documentElement.lang;
            if (docLang) return String(docLang).toLowerCase();
        } catch (e) { /* a restricted WebView: Romanian is the default */ }
        return 'ro';
    }

    /** A UI string: the page's own dictionary first, Romanian/English after. */
    function text(key, ro, en) {
        try {
            if (typeof root._t === 'function') {
                var value = root._t(key);
                if (value && value !== key) return value;
            }
        } catch (e) { /* the dictionary is optional */ }
        return lang() === 'ro' ? ro : en;
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    /** Only https links/photos are shown: a tile property must never be able
     *  to smuggle a script URL or a mixed-content request into the popup. */
    function safeUrl(value) {
        var url = String(value || '').trim();
        return /^https:\/\//i.test(url) ? url : '';
    }

    /** The legend popup: title (RO, then DE), origin, place, text, photo. */
    function popupHtml(props) {
        props = props || {};
        var titleRo = String(props.Titlu_RO || '').trim();
        var titleDe = String(props.Titlu_DE || '').trim();
        var title = titleRo || titleDe || 'Legendarium';
        var html = '<div style="min-width:180px;max-width:260px">';
        html += '<div style="font-weight:700;font-size:0.85rem;margin-bottom:2px">' + escapeHtml(title) + '</div>';
        if (titleRo && titleDe && titleDe !== titleRo) {
            html += '<div style="font-style:italic;font-size:0.78rem;opacity:0.85;margin-bottom:4px">' + escapeHtml(titleDe) + '</div>';
        }
        var image = safeUrl(props.IMAGE_URL);
        if (image) {
            html += '<img src="' + escapeHtml(image) + '" alt="" style="max-width:240px;max-height:160px;display:block;margin:4px 0;border-radius:4px">';
        }
        function row(label, value) {
            var v = String(value || '').trim();
            if (!v) return;
            html += '<div style="font-size:0.78rem;margin-top:3px"><span style="opacity:0.65">' +
                escapeHtml(label) + ':</span> ' + escapeHtml(v) + '</div>';
        }
        row(text('legendarium_origin', 'Origine', 'Origin'), props.Origine);
        row(text('legendarium_place', 'Localizare', 'Place'), props.Localizare);
        var description = String(props.DESCRIPTION || '').trim();
        if (description) {
            html += '<div style="font-size:0.8rem;margin-top:5px;line-height:1.35">' + escapeHtml(description) + '</div>';
        }
        var link = safeUrl(props.IMAGE_LINK_URL);
        var source = String(props.Sursa || '').trim();
        if (link) {
            html += '<div style="font-size:0.78rem;margin-top:5px"><a href="' + escapeHtml(link) +
                '" target="_blank" rel="noopener noreferrer">' + escapeHtml(source || link) + '</a></div>';
        } else if (source) {
            row(text('legendarium_source', 'Sursă', 'Source'), source);
        }
        html += '</div>';
        return html;
    }

    function featureKey(props, lng, lat) {
        props = props || {};
        if (props.GlobalID != null && String(props.GlobalID) !== '') return 'g:' + props.GlobalID;
        if (props.OBJECTID != null && String(props.OBJECTID) !== '') return 'o:' + props.OBJECTID;
        return 'c:' + Number(lng).toFixed(6) + ',' + Number(lat).toFixed(6);
    }

    /**
     * Decoder output ({features:[{type:1,properties,coordinates}]} — see
     * js/pmtiles-decode.js) → a GeoJSON FeatureCollection of points.
     * Duplicate deliveries of the same legend (tile overlaps) collapse by
     * GlobalID/OBJECTID; non-point geometries are counted as skipped.
     */
    function toGeoJSON(readResult) {
        var featuresIn = (readResult && readResult.features) || [];
        var seen = {};
        var collection = { type: 'FeatureCollection', features: [] };
        var skipped = 0;
        featuresIn.forEach(function (f) {
            if (!f || f.type !== 1 || !Array.isArray(f.coordinates)) { skipped += 1; return; }
            f.coordinates.forEach(function (pair) {
                if (!Array.isArray(pair) || pair.length < 2) return;
                var lng = Number(pair[0]), lat = Number(pair[1]);
                if (!isFinite(lng) || !isFinite(lat)) return;
                var key = featureKey(f.properties, lng, lat);
                if (seen[key]) return;
                seen[key] = true;
                collection.features.push({
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [lng, lat] },
                    properties: f.properties || {}
                });
            });
        });
        return { collection: collection, skipped: skipped };
    }

    /* ── the row's status line (same keys/behaviour as the raster reader) ── */

    function setStatus(kind, message) {
        var def = defOf(DEF_ID) || {};
        var ui = def.ui || {};
        var doc = root.document;
        var el = doc && ui.status ? doc.getElementById(ui.status) : null;
        if (!el) return;
        if (kind === 'ok') {
            el.textContent = '';
            el.hidden = true;
            return;
        }
        el.textContent = kind === 'loading'
            ? text('hist_pmtiles_loading', 'Se citește arhiva PMTiles…', 'Reading the PMTiles archive…')
            : text('hist_pmtiles_error', 'Arhiva PMTiles nu poate fi citită: ', 'The PMTiles archive could not be read: ') + message;
        el.hidden = false;
    }

    /* ── the 2D layer ─────────────────────────────────────────────────────── */

    function mapInstance() {
        return root._dlMap || root.map || null;
    }

    function paneName(id) {
        return 'pane_histpm_' + String(id).replace(/[^a-z0-9]+/gi, '_');
    }

    function circleStyle() {
        var def = defOf(DEF_ID) || {};
        var opacity = state.opacity == null ? (def.opacity == null ? 0.8 : def.opacity) : state.opacity;
        return {
            radius: 6,
            color: '#8a5a00',
            weight: 1.5,
            opacity: opacity,
            fillColor: '#ffc832',
            fillOpacity: opacity
        };
    }

    function leafletLayer(map) {
        if (state.layer) return state.layer;
        var L = root.L;
        var def = defOf(DEF_ID);
        if (!L || typeof L.geoJSON !== 'function' || !def) return null;
        var mapInst = map || mapInstance();
        var pane = paneName(DEF_ID);
        if (mapInst && typeof mapInst.createPane === 'function' && !mapInst.getPane(pane)) {
            var created = mapInst.createPane(pane);
            if (created) {
                created.style.zIndex = String(def.z == null ? 845 : def.z);
            }
        }
        var layer = L.geoJSON(null, {
            pane: pane,
            pointToLayer: function (feature, latlng) {
                return L.circleMarker(latlng, circleStyle());
            },
            onEachFeature: function (feature, marker) {
                if (marker && typeof marker.bindPopup === 'function') {
                    marker.bindPopup(popupHtml(feature && feature.properties), { maxWidth: 300 });
                }
            }
        });
        state.layer = layer;
        if (def.ui && def.ui.var2d) root[def.ui.var2d] = layer;
        return layer;
    }

    function isOn() {
        var map = mapInstance();
        return !!(state.layer && map && typeof map.hasLayer === 'function' && map.hasLayer(state.layer));
    }

    function archiveBbox(def) {
        var b = def && def.bounds;   /* Leaflet form: [[south, west], [north, east]] */
        if (!b || !b[0] || !b[1]) return null;
        return { west: Number(b[0][1]), south: Number(b[0][0]), east: Number(b[1][1]), north: Number(b[1][0]) };
    }

    /** Decode the archive once per session; later toggles reuse the points. */
    function loadFeatures() {
        if (state.loaded) return Promise.resolve(state.points);
        if (state.loading) return state.loading;
        var def = defOf(DEF_ID);
        var lib = root.pmtiles;
        var decode = root.DetectLabPmtilesDecode;
        var promise;
        if (!def || !def.url) {
            promise = Promise.reject(new Error('Unknown Legendarium layer definition.'));
        } else if (!lib || typeof lib.PMTiles !== 'function') {
            promise = Promise.reject(new Error('The pmtiles library (js/vendor/pmtiles.js) is not loaded.'));
        } else if (!decode || typeof decode.readFeatures !== 'function') {
            promise = Promise.reject(new Error('The PMTiles decoder (js/pmtiles-decode.js) is not loaded.'));
        } else {
            promise = decode.readFeatures(lib, def.url, archiveBbox(def), {
                layers: [def.sourceLayer || 'volkssagen'],
                maxTiles: MAX_TILES,
                maxZoomCap: def.maxNativeZoom == null ? 15 : def.maxNativeZoom,
                minZoom: def.minNativeZoom == null ? 1 : def.minNativeZoom
            }).then(function (result) {
                var converted = toGeoJSON(result);
                state.points = converted.collection.features.length;
                state.skipped = converted.skipped;
                state.loaded = true;
                if (state.layer && typeof state.layer.addData === 'function') {
                    state.layer.addData(converted.collection);
                }
                return state.points;
            });
        }
        state.loading = promise.then(function (n) {
            state.loading = null;
            return n;
        }, function (error) {
            state.loading = null;   /* the next toggle tries again */
            throw error;
        });
        return state.loading;
    }

    /* ── the row's switch / slider ────────────────────────────────────────── */

    function toggle(on) {
        var def = defOf(DEF_ID);
        if (!def) return;
        var ui = def.ui || {};
        var doc = root.document;
        var map = mapInstance();
        var layer = leafletLayer(map);
        var checkbox = doc && ui.toggle ? doc.getElementById(ui.toggle) : null;
        if (checkbox && checkbox.checked !== !!on) checkbox.checked = !!on;
        if (!layer || !map) return;

        if (on) {
            var master = doc && ui.parent ? doc.getElementById(ui.parent) : null;
            if (master && !master.checked) {
                master.checked = true;
                if (typeof root.toggleHistPremiumLayer === 'function') root.toggleHistPremiumLayer(true);
            }
            if (!map.hasLayer(layer)) layer.addTo(map);
            if (!state.loaded) {
                setStatus('loading');
                loadFeatures().then(function () {
                    setStatus('ok');
                }, function (error) {
                    setStatus('error', describe(error));
                });
            }
        } else {
            if (map.hasLayer(layer)) map.removeLayer(layer);
            setStatus('ok');
        }
    }

    /** The row's opacity slider: 0–100 (percent), applied to every marker. */
    function setOpacity(value) {
        var pct = Number(value);
        if (!isFinite(pct)) return;
        pct = Math.max(0, Math.min(100, pct));
        state.opacity = pct / 100;
        var def = defOf(DEF_ID) || {};
        var ui = def.ui || {};
        var doc = root.document;
        var shown = String(Math.round(pct));
        if (doc && ui.pct) {
            var label = doc.getElementById(ui.pct);
            if (label) label.textContent = shown + '%';
        }
        if (doc && ui.slider) {
            var slider = doc.getElementById(ui.slider);
            if (slider && slider.value !== shown) slider.value = shown;
        }
        if (state.layer && typeof state.layer.eachLayer === 'function') {
            var style = circleStyle();
            state.layer.eachLayer(function (marker) {
                if (marker && typeof marker.setStyle === 'function') marker.setStyle(style);
            });
        }
    }

    /* ── country gating + cleanup ─────────────────────────────────────────── */

    function countriesOf(id) {
        var def = defOf(id);
        if (id !== DEF_ID && root.DetectLabHistPmtiles &&
            typeof root.DetectLabHistPmtiles.countries === 'function') {
            return root.DetectLabHistPmtiles.countries(id);
        }
        return (def && Array.isArray(def.countries) ? def.countries : []).slice();
    }

    /** Is the sublayer offered for this country? No country = global view. */
    function availableFor(id, iso) {
        var code = String(iso || '').toUpperCase();
        if (!code || code === 'ALL') return true;
        return countriesOf(id).indexOf(code) !== -1;
    }

    function isOnId(id) {
        if (id === DEF_ID) return isOn();
        var api = root.DetectLabHistPmtiles;
        return !!(api && typeof api.isOn === 'function' && api.isOn(id));
    }

    function turnOff(id) {
        if (id === DEF_ID) {
            toggle(false);
            return;
        }
        var api = root.DetectLabHistPmtiles;
        if (api && typeof api.toggle === 'function') api.toggle(id, false);
    }

    /**
     * Called on every country change (js/map-app.js filterLayersForCountry):
     * any of the five bukowina1856 sublayers that is ON but not offered for
     * the selected country is switched off — layer (and, in the 3D view, the
     * mirrored source) removed, checkbox unchecked. Returns the ids turned
     * off, for tests/diagnostics.
     */
    function filterForCountry(iso) {
        var turnedOff = [];
        var code = String(iso || '').toUpperCase();
        if (!code || code === 'ALL') return turnedOff;
        IDS.forEach(function (id) {
            if (!availableFor(id, code) && isOnId(id)) {
                turnOff(id);
                turnedOff.push(id);
            }
        });
        return turnedOff;
    }

    /* ── the row's globals ────────────────────────────────────────────────── */

    function install() {
        root.toggleLegendariumMap = function (on) { toggle(on); };
        root.setLegendariumMapOpacity = function (value) { setOpacity(value); };
    }

    var api = {
        VERSION: VERSION,
        DEF_ID: DEF_ID,
        RASTER_IDS: RASTER_IDS.slice(),
        IDS: IDS.slice(),
        toggle: toggle,
        setOpacity: setOpacity,
        isOn: isOn,
        availableFor: availableFor,
        filterForCountry: filterForCountry,
        popupHtml: popupHtml,
        toGeoJSON: toGeoJSON,
        _reset: function () {
            state = { layer: null, loaded: false, loading: null, opacity: null, points: 0, skipped: 0 };
        },
        _state: function () { return state; }
    };

    root.DetectLabBukowina1856 = api;
    if (typeof module === 'object' && module && module.exports) module.exports = api;
    install();
}(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this));
