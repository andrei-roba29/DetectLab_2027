/* Rich, shared hover/click popups for the four Heritage point sources.
 * The MapLibre overlay is non-interactive: pick its rendered features through
 * Leaflet mouse events, without changing the country filters or tile layers. */
(function (root) {
    'use strict';
    var BASE = 'https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Heritage/';
    var classes = new Map(), wikipedia = new Map(), tagDescriptions = new Map();
    var classesJob = null;
    function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
        return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
    }); }
    function text(v) { return v == null ? '' : String(v).trim(); }
    function nonempty(v) { return text(v) !== ''; }
    function safeUrl(v) {
        try { var u = new URL(text(v)); return /^https?:$/.test(u.protocol) ? u.href : ''; }
        catch (e) { return ''; }
    }
    function link(url, title, cls) {
        return url ? '<a class="' + (cls || '') + '" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(title) + '</a>' : '';
    }
    function qid(v) { var m = text(v).match(/(?:^|\/)(Q\d+)$/i); return m ? m[1].toUpperCase() : ''; }
    function wikidataLink(v) { var id = qid(v); return id ? 'https://www.wikidata.org/wiki/' + id : ''; }
    function wikitext(value) {
        return text(value).replace(/\[\[([^\]]+)\]\]/g, function (_, inner) {
            var parts = inner.split('|'); return parts[parts.length - 1];
        }).replace(/\[\[|\]\]/g, '').replace(/\{\{[^}]*\}\}/g, '').replace(/'{2,}/g, '').trim();
    }
    function flag(iso) {
        iso = text(iso).toUpperCase();
        return /^[A-Z]{2}$/.test(iso) && iso !== 'XK'
            ? Array.from(iso).map(function (c) { return String.fromCodePoint(127397 + c.charCodeAt(0)); }).join('') : '';
    }
    function countryName(iso, chosenName) {
        if (chosenName) return chosenName;
        try { return new Intl.DisplayNames([root._currentLang && root._currentLang() || 'en'], {type:'region'}).of(iso) || iso; }
        catch (e) { return iso; }
    }
    function coordsOf(feature, latlng) {
        var geom = feature && feature.geometry;
        var p = geom && geom.type === 'Point' && geom.coordinates;
        if (p && Number.isFinite(+p[0]) && Number.isFinite(+p[1])) return {lat:+p[1], lng:+p[0]};
        return {lat:latlng.lat, lng:latlng.lng};
    }
    function fields(feature) {
        var p = feature.properties || {};
        if (typeof p.props === 'string') { try { return Object.assign({}, p, JSON.parse(p.props)); } catch (e) {} }
        if (p.props && typeof p.props === 'object') return Object.assign({}, p, p.props);
        return p;
    }
    function classIds(value) { return text(value).split(',').map(function (v) { return qid(v); }).filter(Boolean); }
    function titleBox(name, subtitle, local, photo) {
        return '<div class="heritage-popup-head">' +
            (photo ? '<img class="heritage-popup-photo" src="' + esc(photo) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '') +
            '<div><strong>' + esc(name) + '</strong>' +
            (local && local !== name ? '<div class="heritage-popup-local">' + esc(local) + '</div>' : '') +
            (subtitle ? '<div class="heritage-popup-subtitle">' + esc(subtitle) + '</div>' : '') +
            '</div></div>';
    }
    function badge(value, className) { return '<span class="heritage-popup-badge ' + (className || '') + '">' + esc(value) + '</span>'; }
    function story(links) { return '<div class="heritage-popup-story"><span>Full story →</span> ' + links.filter(Boolean).join(' ') + '</div>'; }
    function wikidataHTML(p, context, extra) {
        var ids = classIds(p.cls), main = ids.length ? classes.get(ids[0]) || ids[0] : '';
        var image = nonempty(p.img) ? 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(text(p.img).replace(/_/g, ' ')) + '?width=400' : '';
        var chips = ids.map(function (id) { return link(wikidataLink(id), classes.get(id) || id, 'heritage-popup-chip'); });
        var url = wikidataLink(p.qid);
        return titleBox(p.label || p.label_local || p.qid || 'Wikidata', main, p.label_local, image) +
            (ids.length ? '<div class="heritage-popup-tags"><span>wd</span> ' + chips.join(' ') + '</div>' : '') +
            '<div class="heritage-popup-meta">' + esc(flag(context.iso)) + ' ' + esc(countryName(context.iso, context.name)) + '</div>' +
            (nonempty(p.des) ? '<div class="heritage-popup-meta">🏛 ' + esc(p.des) + '</div>' : '') +
            (nonempty(p.gone) ? badge('Gone', 'is-damaged') : '') + (nonempty(p.ended) ? badge('Ended', 'is-damaged') : '') +
            story([extra.wikipedia ? link(extra.wikipedia, 'Wikipedia ↗') : '', link(url, 'Wikidata ↗')]);
    }
    function parseOther(raw) {
        if (!nonempty(raw)) return {};
        if (typeof raw === 'object') return raw;
        try {
            var parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        } catch (e) {}
        var result = {};
        text(raw).split(';').forEach(function (entry) {
            var pos = entry.indexOf('=');
            if (pos > 0) result[entry.slice(0, pos).trim()] = entry.slice(pos + 1).trim();
        });
        return result;
    }
    var TAG_FIELDS = ['worship','religion','building','amenity','historic','heritage','museum',
        'denomination','material','architecture','subject','inscription'];
    var INTERNAL_TAGS = {status:1, gone:1, parts:1, height:1, levels:1, id:1,
        wikidata:1, highway:1, damage_event:1, damage_type:1, damage_date:1,
        name:1, name_en:1, other:1};
    function cleanTag(v) { return text(v).replace(/\[\+\+|\+\+\]|\+\+/g, '').trim(); }
    function osmTags(p) {
        var tags = {};
        var other = parseOther(p.other);
        TAG_FIELDS.forEach(function (key) { if (nonempty(p[key])) tags[key] = cleanTag(p[key]); });
        Object.keys(other).forEach(function (rawKey) {
            var key = cleanTag(rawKey).toLowerCase(), value = cleanTag(other[rawKey]);
            if (key && !INTERNAL_TAGS[key] && value && !tags[key]) tags[key] = value;
        });
        // `worship=christian` and `religion=christian` occasionally describe
        // the same feature. Keep the actual worship key/link, not two chips.
        if (tags.worship && tags.religion === tags.worship) delete tags.religion;
        return tags;
    }
    function wikiTitle(key, value) { return 'Tag:' + key + '=' + value; }
    function osmWikiUrl(key, value) {
        return 'https://wiki.openstreetmap.org/wiki/' + (value ? 'Tag:' + encodeURIComponent(key) + '=' + encodeURIComponent(value) : 'Key:' + encodeURIComponent(key));
    }
    function osmRecordUrl(value) {
        var v = text(value); return /^(node|way|relation)\/\d+$/.test(v) ? 'https://www.openstreetmap.org/' + v : '';
    }
    function damageDate(value) {
        var v = cleanTag(value), match = v.match(/^(\d{4})[-/]?(\d{2})[-/]?(\d{2})$/);
        if (!match) return v;
        var date = new Date(Date.UTC(+match[1], +match[2] - 1, +match[3]));
        return date.getUTCFullYear() === +match[1] && date.getUTCMonth() === +match[2] - 1 && date.getUTCDate() === +match[3]
            ? match[1] + '-' + match[2] + '-' + match[3] : v;
    }
    function osmHTML(p, kind, extra) {
        extra = extra || {};
        var name = cleanTag(p.name || p.name_en);
        var tags = name ? osmTags(p) : {}; // unnamed records have no public tag list
        var chips = Object.keys(tags).map(function (key) {
            var value = tags[key], description = extra.descriptions && extra.descriptions[key + '=' + value];
            var tip = key + '=' + value + (description ? ': ' + description : '');
            // Only the VALUE is printed beside the name; the key and cached
            // wiki extract remain available via tooltip and screen reader.
            return '<a class="heritage-popup-chip heritage-popup-osm-chip" href="' + esc(osmWikiUrl(key, value)) +
                '" title="' + esc(tip) + '" aria-label="' + esc(tip) +
                '" target="_blank" rel="noopener noreferrer">' + esc(value) + '</a>';
        });
        var damage = kind === 'damage' ? ['damage_event','damage_type','damage_date'].filter(function (key) {
            return nonempty(p[key]);
        }).map(function (key) {
            var value = key === 'damage_date' ? damageDate(p[key]) : cleanTag(p[key]);
            return '<div class="heritage-popup-meta"><b>' + esc(key.replace('_',' ')) + ':</b> ' + esc(value) + '</div>';
        }).join('') : '';
        return (name ? '<div class="heritage-popup-osm-head"><strong>' + esc(name) + '</strong>' +
            chips.join(' ') + (kind === 'damage' && text(p.gone) === '1' ? badge('Destroyed', 'is-damaged') : '') +
            '</div>' : (kind === 'damage' && text(p.gone) === '1' ? badge('Destroyed', 'is-damaged') : '')) +
            damage +
            story([link(osmRecordUrl(p.id), 'open on OpenStreetMap ↗'), link(wikidataLink(p.wikidata), 'Wikidata ↗')]);
    }
    function inventoriesHTML(p, context) {
        var country = text(p.iso3).toUpperCase();
        var licence = text(p.licence_class);
        var record = safeUrl(p.url);
        var badges = [country ? badge((flag(context.iso) ? flag(context.iso) + ' ' : '') + country) : '',
            nonempty(p.kind) ? badge('kind: ' + p.kind) : '', nonempty(p.designation) ? badge(p.designation) : ''];
        var provider = text(p.source).replace(/^[a-z]{3}-/i, '').replace(/[-_]+/g, ' ').trim();
        return titleBox(wikitext(p.name) || p.id || p.rid || 'Heritage record', '', provider) +
            '<div class="heritage-popup-tags">' + badges.filter(Boolean).join(' ') + '</div>' +
            (licence ? '<div class="heritage-popup-meta">licence: ' + badge(licence, licence.toLowerCase() === 'open' ? 'is-open' : 'is-unknown') + '</div>' : '') +
            (nonempty(p.disputed) ? badge('Disputed', 'is-damaged') : '') +
            story([link(record, 'Open record ↗'), link(wikidataLink(p.wikidata), 'Wikidata ↗')]);
    }
    function firstSentence(v) {
        var s = text(v).replace(/\s+/g, ' ');
        // Do not cut at abbreviations like "e.g. church". A sentence end is
        // followed by the next capitalized sentence (or the end of the text).
        var match = s.match(/^.{1,320}?[.!?](?=\s+[A-ZÀ-Þ]|$)/);
        return (match ? match[0] : s.slice(0, 240)).trim();
    }
    function classIndex() {
        if (classesJob) return classesJob;
        classesJob = fetch(BASE + 'wikidata-all-classes.json').then(function (r) {
            if (!r.ok) throw new Error('Class index HTTP ' + r.status);
            return r.json();
        }).then(function (records) {
            if (Array.isArray(records)) records.forEach(function (row) {
                if (row && qid(row.q) && nonempty(row.label)) classes.set(qid(row.q), text(row.label));
            });
            return classes;
        }).catch(function () { return classes; }); // Q-id fallback remains available
        return classesJob;
    }
    function cached(cache, key, url, parse, session, repaint) {
        if (!key) return;
        var entry = cache.get(key);
        if (!entry) {
            var controller = new AbortController();
            entry = {controller:controller, cache:cache, key:key, done:false, value:null};
            cache.set(key, entry);
            entry.promise = fetch(url, {signal:controller.signal}).then(function (r) {
                if (!r.ok) throw new Error('API HTTP ' + r.status);
                return r.json();
            }).then(parse).then(function (value) {
                entry.value = value || null; entry.done = true; entry.controller = null;
                return entry.value;
            }).catch(function (error) {
                if (controller.signal.aborted && cache.get(key) === entry) cache.delete(key);
                else { entry.done = true; entry.controller = null; }
                return null;
            });
        }
        if (!entry.done) {
            session.pending.add(entry);
            entry.promise.then(function () { if (session.current()) repaint(); });
        }
        return entry.value;
    }
    function wikipediaUrl(q, session, repaint) {
        if (!q) return '';
        var url = 'https://www.wikidata.org/w/api.php?action=wbgetentities&ids=' + encodeURIComponent(q) +
            '&props=sitelinks&sitefilter=rowiki,enwiki,huwiki&format=json&origin=*';
        return cached(wikipedia, q, url, function (data) {
            var links = data && data.entities && data.entities[q] && data.entities[q].sitelinks || {};
            var site = ['rowiki','enwiki','huwiki'].map(function (key) { return links[key]; }).find(function (v) { return v && v.title; });
            if (!site) return '';
            var domain = {rowiki:'ro', enwiki:'en', huwiki:'hu'}[site.site] || '';
            if (!domain) return '';
            return 'https://' + domain + '.wikipedia.org/wiki/' + encodeURIComponent(site.title.replace(/ /g, '_'));
        }, session, repaint) || '';
    }
    function description(key, value, session, repaint) {
        var id = key + '=' + value;
        var api = 'https://wiki.openstreetmap.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&titles=' +
            encodeURIComponent(wikiTitle(key, value)) + '&format=json&origin=*';
        return cached(tagDescriptions, id, api, function (data) {
            var pages = data && data.query && data.query.pages || {};
            var page = Object.values(pages)[0];
            return page && !page.missing ? firstSentence(page.extract) : '';
        }, session, repaint);
    }
    function abortPending(session) {
        if (!session) return;
        session.pending.forEach(function (entry) {
            if (entry.controller) {
                entry.controller.abort();
                if (entry.cache.get(entry.key) === entry) entry.cache.delete(entry.key);
            }
        });
        session.pending.clear();
    }
    function truthyValue(v) { return v === true || v === 1 || v === '1' || text(v) === 'true'; }
    function firstOf(p, fields) {
        for (var i = 0; i < (fields || []).length; i++) {
            if (nonempty(p[fields[i]])) return { field: fields[i], value: text(p[fields[i]]) };
        }
        return null;
    }
    // A source with a declarative popup spec (the UNESCO pair, from the
    // terrain viewer's source entries): title fields, subtitle, photo,
    // labelled rows, hidden fields and validated links. Deterministic.
    function specHTML(p, spec, country) {
        var titleHit = firstOf(p, spec.title);
        var local = '';
        (spec.title || []).forEach(function (f) {
            if (!local && (!titleHit || f !== titleHit.field) && nonempty(p[f]) && text(p[f]) !== (titleHit ? titleHit.value : '')) local = text(p[f]);
        });
        var subtitleHit = firstOf(p, spec.subtitle);
        var photo = spec.image && spec.image.field ? safeUrl(p[spec.image.field]) : '';
        var head = titleBox(titleHit ? titleHit.value : 'UNESCO', subtitleHit ? subtitleHit.value : '', local, photo);
        var badges = truthyValue(p.danger) ? [badge('In danger', 'is-damaged')] : [];
        var known = {};
        (spec.title || []).concat(spec.subtitle || []).forEach(function (f) { known[f] = 1; });
        if (spec.image && spec.image.field) known[spec.image.field] = 1;
        (spec.fields || []).forEach(function (f) { known[f.field] = 1; });
        (spec.hide || []).forEach(function (f) { known[f] = 1; });
        var rows = (spec.fields || []).map(function (f) {
            if (f.field === 'danger' && badges.length) return ''; // the badge says it
            var v = text(p[f.field]);
            if (!v) return '';
            return '<div class="heritage-popup-meta"><b>' + esc(f.label) + ':</b> ' + esc(v) + (f.suffix ? esc(f.suffix) : '') + '</div>';
        }).join('');
        if (spec.rest !== false) {
            rows += Object.keys(p).filter(function (k) {
                return !known[k] && nonempty(p[k]) && typeof p[k] !== 'object';
            }).map(function (k) {
                return '<div class="heritage-popup-meta"><b>' + esc(k) + ':</b> ' + esc(text(p[k])) + '</div>';
            }).join('');
        }
        var links = (spec.links || []).map(function (linkSpec) {
            var v = text(p[linkSpec.field]);
            if (linkSpec.pattern) {
                try { if (!new RegExp(linkSpec.pattern).test(v)) return ''; } catch (e) { return ''; }
            }
            var href = String(linkSpec.url || '').split('{' + linkSpec.field + '}').join(v);
            return link(safeUrl(href), linkSpec.label + ' ↗');
        }).filter(Boolean);
        return head +
            '<div class="heritage-popup-meta">' + esc(flag(country.iso)) + ' ' + esc(countryName(country.iso, country.name)) + '</div>' +
            (badges.length ? '<div class="heritage-popup-tags">' + badges.join(' ') + '</div>' : '') +
            rows + story(links);
    }
    function attach(map, leaflet, sources, active, getCountry, getLabel) {
        classIndex(); // once on startup, not once per popup
        // The MapLibre canvas is mounted next to (not inside) Leaflet's map
        // pane. Its z-index therefore covers Leaflet's default popup pane as
        // a whole, regardless of the popup's own z-index. Mount just these
        // cards in a viewport-level pane above the canvas. Follow the map
        // pane's offset so Leaflet's layer-point popup positions still align
        // during pan/zoom; do not raise the entire map pane over the points.
        var paneName = 'heritageFeaturePopupPane';
        var pane = leaflet.getPane && leaflet.getPane(paneName);
        if (!pane && leaflet.createPane) pane = leaflet.createPane(paneName, leaflet.getContainer());
        if (pane) {
            pane.style.zIndex = '910';
            pane.style.pointerEvents = 'none';
            function positionPane() {
                var pos = leaflet._getMapPanePos && leaflet._getMapPanePos();
                if (!pos && root.L.DomUtil && leaflet.getPane) {
                    pos = root.L.DomUtil.getPosition(leaflet.getPane('mapPane'));
                }
                if (pos && root.L.DomUtil && root.L.DomUtil.setPosition) {
                    root.L.DomUtil.setPosition(pane, pos);
                }
            }
            positionPane();
            leaflet.on('move zoom zoomanim resize', positionPane);
        }
        var current = null, popup = null;
        function close() {
            var prev = current; current = null;
            abortPending(prev);
            if (popup) { var old = popup; popup = null; leaflet.closePopup(old); }
        }
        function layers() {
            return sources.filter(function (s) { return active[s.id]; }).reduce(function (ids, s) {
                return ids.concat(['heritage-' + s.id + '-shape-fill', 'heritage-' + s.id + '-shape-line',
                    'heritage-' + s.id].filter(function (id) { return !!map.getLayer(id); }));
            }, []);
        }
        function pick(event) {
            var context = getCountry();
            if (!context || !event || !event.latlng) return null;
            var ids = layers(); if (!ids.length) return null;
            var p = map.project([event.latlng.lng, event.latlng.lat]);
            var hits = [];
            try {
                hits = map.queryRenderedFeatures(p, {layers:ids});
                if (!hits.length) hits = map.queryRenderedFeatures([[p.x-6,p.y-6],[p.x+6,p.y+6]], {layers:ids});
            } catch (e) { /* the source is between tile/style updates */ }
            var f = hits[0];
            if (!f) return null;
            var source = sources.find(function (s) {
                return f.layer && (f.layer.id === 'heritage-' + s.id ||
                    f.layer.id.indexOf('heritage-' + s.id + '-shape-') === 0);
            });
            if (!source) return null;
            var props = fields(f);
            return {kind:source.id, feature:f, props:props, latlng:coordsOf(f,event.latlng),
                key:source.id + ':' + (props.qid || props.rid || props.id || f.id || JSON.stringify(f.geometry))};
        }
        function render(session) {
            if (current !== session || !popup) return;
            var p = session.item.props, kind = session.item.kind;
            var extras = {descriptions:{}};
            if (kind === 'wikidata') {
                extras.wikipedia = wikipediaUrl(qid(p.qid), session, function () { render(session); });
            } else if ((kind === 'osm' || kind === 'damage') && nonempty(p.name || p.name_en)) {
                var tags = osmTags(p);
                Object.keys(tags).forEach(function (key) {
                    var value = description(key, tags[key], session, function () { render(session); });
                    if (value) extras.descriptions[key + '=' + tags[key]] = value;
                });
            }
            var srcSpec = (sources.find(function (s) { return s.id === kind; }) || {}).popup || null;
            var html = kind === 'wikidata' ? wikidataHTML(p, session.country, extras) :
                kind === 'inventories' ? inventoriesHTML(p, session.country) :
                srcSpec ? specHTML(p, srcSpec, session.country) : osmHTML(p, kind, extras);
            popup.setContent('<div class="heritage-popup">' + html + '</div>');
        }
        function show(item, pin) {
            var context = getCountry(); if (!context) return close();
            if (current && current.item.key === item.key) {
                if (pin) current.pinned = true;
                return;
            }
            close();
            var session = {item:item, country:context, pinned:!!pin, pending:new Set()};
            session.current = function () { return current === session; };
            current = session;
            popup = root.L.popup({closeButton:true, autoClose:true, closeOnClick:false, anchor:'bottom',
                offset:[0,-12], autoPan:!!pin, maxWidth:400,
                pane:pane ? paneName : 'popupPane', className:'heritage-feature-popup'}).setLatLng(item.latlng);
            popup.on('remove', function () { if (current === session) close(); });
            popup.setContent('<div class="heritage-popup"></div>').openOn(leaflet);
            render(session);
            if (item.kind === 'wikidata') classIndex().then(function () { if (session.current()) render(session); });
        }
        function hover(event) {
            if (current && current.pinned) return;
            var hit = pick(event);
            if (hit) show(hit, false);
            else close();
        }
        leaflet.on('mousemove', hover);
        leaflet.on('click', function (event) {
            var hit = pick(event);
            if (hit) show(hit, true);
            else close();
        });
        leaflet.getContainer().addEventListener('mouseleave', function () { if (!current || !current.pinned) close(); });
        document.addEventListener('keydown', function (event) { if (event.key === 'Escape') close(); });
        document.addEventListener('detectlab:country-selected', close);
        document.addEventListener('detectlab:country-cleared', close);
        return {close:close};
    }
    root.DetectLabHeritagePopups = {attach:attach, _test:{wikitext:wikitext, parseOther:parseOther,
        osmTags:osmTags, osmHTML:osmHTML, wikidataHTML:wikidataHTML, inventoriesHTML:inventoriesHTML, specHTML:specHTML,
        classIndex:classIndex, classes:classes, wikipedia:wikipedia, descriptions:tagDescriptions,
        safeUrl:safeUrl, coordsOf:coordsOf}};
})(window);
