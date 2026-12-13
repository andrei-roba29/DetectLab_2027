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
    function wikidataHTML(p, context, position, extra) {
        var ids = classIds(p.cls), main = ids.length ? classes.get(ids[0]) || ids[0] : '';
        var image = nonempty(p.img) ? 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(text(p.img).replace(/_/g, ' ')) + '?width=400' : '';
        var chips = ids.map(function (id) { return link(wikidataLink(id), classes.get(id) || id, 'heritage-popup-chip'); });
        var url = wikidataLink(p.qid);
        var hist = 'https://terrain-viewer.iconem.com/?appMode=historical&viewMode=2d&lat=' + encodeURIComponent(position.lat) + '&lng=' + encodeURIComponent(position.lng) + '&zoom=8';
        return titleBox(p.label || p.label_local || p.qid || 'Wikidata', main, p.label_local, image) +
            (ids.length ? '<div class="heritage-popup-tags"><span>wd</span> ' + chips.join(' ') + '</div>' : '') +
            '<div class="heritage-popup-meta">' + esc(flag(context.iso)) + ' ' + esc(countryName(context.iso, context.name)) + '</div>' +
            (nonempty(p.des) ? '<div class="heritage-popup-meta">🏛 ' + esc(p.des) + '</div>' : '') +
            (nonempty(p.gone) ? badge('Gone', 'is-damaged') : '') + (nonempty(p.ended) ? badge('Ended', 'is-damaged') : '') +
            story([extra.wikipedia ? link(extra.wikipedia, 'Wikipedia ↗') : '', link(url, 'Wikidata ↗')]) +
            '<div class="heritage-popup-historical">this place in ' + link(hist, 'historical imagery ↗') + '</div>';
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
    var TAG_FIELDS = ['historic','worship','heritage','museum','status','gone','damage_event','damage_type','damage_date','amenity','building','highway','height','levels','parts'];
    function osmTags(p) {
        var tags = {};
        var other = parseOther(p.other);
        TAG_FIELDS.forEach(function (key) { if (nonempty(p[key])) tags[key] = text(p[key]); });
        Object.keys(other).forEach(function (key) {
            var value = other[key];
            if (nonempty(value) && !nonempty(tags[key])) tags[key] = text(value);
        });
        return tags;
    }
    function wikiTitle(key, value) { return 'Tag:' + key + '=' + value; }
    function osmWikiUrl(key, value) {
        return 'https://wiki.openstreetmap.org/wiki/' + (value ? 'Tag:' + encodeURIComponent(key) + '=' + encodeURIComponent(value) : 'Key:' + encodeURIComponent(key));
    }
    function osmRecordUrl(value) {
        var v = text(value); return /^(node|way|relation)\/\d+$/.test(v) ? 'https://www.openstreetmap.org/' + v : '';
    }
    function osmHTML(p, kind, extra) {
        var tags = osmTags(p);
        var lines = Object.keys(tags).map(function (key) {
            var value = tags[key], id = key + '=' + value;
            var description = extra.descriptions && extra.descriptions[id];
            return '<div class="heritage-popup-tag"><span>osm ' + esc(key) + '</span> ' +
                link(osmWikiUrl(key, value), key + '=' + value, 'heritage-popup-chip') +
                (description ? '<span class="heritage-popup-description">' + esc(description) + '</span>' : '') + '</div>';
        });
        return titleBox(p.name || p.name_en || p.id || (kind === 'damage' ? 'OSM destroyed and damaged' : 'OSM'), '', p.name_en) +
            (kind === 'damage' && text(p.gone) === '1' ? badge('Destroyed', 'is-damaged') : '') +
            (lines.length ? '<div class="heritage-popup-tags">' + lines.join('') + '</div>' : '') +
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
        var match = s.match(/^.{1,320}?[.!?](?=\s|$)/);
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
    function attach(map, leaflet, sources, active, getCountry, getLabel) {
        classIndex(); // once on startup, not once per popup
        var current = null, popup = null;
        function close() {
            var prev = current; current = null;
            abortPending(prev);
            if (popup) { var old = popup; popup = null; leaflet.closePopup(old); }
        }
        function layers() { return sources.filter(function (s) { return active[s.id]; }).map(function (s) { return 'heritage-' + s.id; })
            .filter(function (id) { return !!map.getLayer(id); }); }
        function pick(event) {
            if (!getCountry()) return null;
            var ids = layers(); if (!ids.length) return null;
            var p = map.project([event.latlng.lng, event.latlng.lat]);
            var hits = map.queryRenderedFeatures(p, {layers:ids});
            if (!hits.length) hits = map.queryRenderedFeatures([[p.x-5,p.y-5],[p.x+5,p.y+5]], {layers:ids});
            var f = hits[0]; if (!f) return null;
            var source = sources.find(function (s) { return f.layer && f.layer.id === 'heritage-' + s.id; });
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
            } else if (kind === 'osm' || kind === 'damage') {
                var tags = osmTags(p);
                Object.keys(tags).forEach(function (key) {
                    var value = description(key, tags[key], session, function () { render(session); });
                    if (value) extras.descriptions[key + '=' + tags[key]] = value;
                });
            }
            var html = kind === 'wikidata' ? wikidataHTML(p, session.country, session.item.latlng, extras) :
                kind === 'inventories' ? inventoriesHTML(p, session.country) : osmHTML(p, kind, extras);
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
                offset:[0,-12], autoPan:!!pin, maxWidth:400, className:'heritage-feature-popup'}).setLatLng(item.latlng);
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
        osmTags:osmTags, osmHTML:osmHTML, wikidataHTML:wikidataHTML, inventoriesHTML:inventoriesHTML,
        classIndex:classIndex, classes:classes, wikipedia:wikipedia, descriptions:tagDescriptions,
        safeUrl:safeUrl, coordsOf:coordsOf}};
})(window);
