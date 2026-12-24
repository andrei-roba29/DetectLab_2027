/* Node regression for the per-source MapLibre filters and the shared country UI.
 * Live tiles / rendered-feature boundary checks still require a browser with
 * access to the public Supabase bucket. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const src = fs.readFileSync('js/heritage-global.js', 'utf8');
const translations = fs.readFileSync('js/heritage-i18n.js', 'utf8');
const html = fs.readFileSync('index.html', 'utf8');
assert(!html.includes('uk-heritage-layers.js'));
// The bucket archives are DetectLab's own mirrors: no source may name the
// upstream catalog origin — except the two UNESCO exports (v504), which are
// first-party constants read from the same catalog the mirrors come from
// (no bucket copy exists yet). Anything else naming the origin fails here.
const catalogUrls = src.match(/terria-catalog\.prod\.[^'"]+/g) || [];
assert(catalogUrls.length === 2 &&
    catalogUrls.some(u => u.includes('unesco-open-sites.geojson')) &&
    catalogUrls.some(u => u.includes('unesco-open-components.pmtiles')),
    'only the two UNESCO exports may name the catalog origin: ' + catalogUrls.join(','));
class Element {
    constructor() {
        this.children = []; this.attrs = {}; this.style = {}; this.classes = new Set();
        this.classList = { toggle: (k,on) => on ? this.classes.add(k) : this.classes.delete(k),
            add:k => this.classes.add(k), remove:k => this.classes.delete(k), contains:k => this.classes.has(k) };
        this.hidden = false;
    }
    appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        this.children.push(child); child.parentNode = this; return child;
    }
    removeChild(child) { this.children.splice(this.children.indexOf(child),1); child.parentNode = null; return child; }
    append(...children) { children.forEach(c => this.appendChild(c)); }
    addEventListener(type, fn) { this['on' + type] = fn; }
    setAttribute(k, v) { this.attrs[k] = v; }
    querySelector(q) { return q === 'input' ? this.children[0]?.children[1]?.children[0] : this.children.find(c => c.className === 'heritage-global-status'); }
}
const ids = new Map(['globalHeritageRow','heritageSubLayers','globalHeritageSubLayers','globalHeritageExpand'].map(k => [k,new Element()]));
const events = {};
ids.set('globalHeritageTitle', new Element());
const danishGroup = new Element(), danishBody = new Element();
ids.set('danishGroup_heritage',danishGroup);
ids.set('danishHeritageSubLayers',danishBody);
danishGroup.appendChild(danishBody);
const danishRows = [new Element(),new Element()];
danishRows.forEach(row => danishBody.appendChild(row));
const doc = { documentElement:{lang:'en'}, getElementById: k => ids.get(k) || Array.from(ids.values()).flatMap(e => e.children).find(e => e.id === k), createElement: () => new Element(), head:new Element(),
    addEventListener: (k, cb) => events[k] = cb };
const poly = (a,b,c,d) => ({type:'Feature',geometry:{type:'Polygon',coordinates:[[[a,b],[c,b],[c,d],[a,d],[a,b]]]},properties:{}});
const features = {DE:poly(5,47,15,55), FR:poly(-5,42,8,51), RO:poly(20,43,30,49)};
const leaflet = { getContainer:() => new Element(), getCenter:() => ({lng:10,lat:50}),getZoom:() => 8,on(){} };
const styles = {
    inventories:['sources-all.pmtiles','sources'],wikidata:['wikidata-heritage.pmtiles','wikidata'],
    damage:['osm-damage-planet.pmtiles','damage'],osm:['osm-heritage-planet.pmtiles','osm']
};
const calls = [];
class MockMap {
    constructor() { this.sources = {}; this.layers = {}; setImmediate(() => this.load()); }
    on(type, cb) { if (type === 'load') this.load = cb; }
    once(type, cb) { if (type === 'load') this.load = cb; }
    addSource(id, data) { this.sources[id] = {...data,setData(next) { this.data=next; }}; }
    getSource(id) { return this.sources[id]; }
    addLayer(layer) { this.layers[layer.id] = layer; }
    getLayer(id) { return this.layers[id]; }
    getStyle() { return {layers:Object.values(this.layers),sources:this.sources}; }
    setFilter(id, value) { calls.push([id,value]); this.layers[id].filter = value; }
    setLayoutProperty(id, _, value) { this.layers[id].layout.visibility = value; }
    setPaintProperty(id, key, value) { this.layers[id].paint[key]=value; }
    querySourceFeatures() { return []; }
    resize(){} jumpTo(){} project(){ return {x:0,y:0}; }
}
const gl = {Map:MockMap,addProtocol(){}}, root = {setTimeout,clearTimeout,
    _dlMap:leaflet, maplibregl:gl, pmtiles:{Protocol:class { tile() {} },
        PMTiles:class { constructor(url) { this.url = url; } getMetadata() {
            return Promise.resolve({vector_layers:this.url.includes('damage')
                ? [{id:'damage'},{id:'shapes'},{id:'sharp'}] : [{id:'osm_shapes'}]});
        } }},
    DetectLabGlobeGate:{getCountryFeature: iso => features[iso]},
    L:{popup() { throw Error('No popup expected'); }}
};
const ctx = {window:root,document:doc,Number,Promise,console,
    setTimeout,clearTimeout,fetch:async url => ({ok:true,json:async () => {
        const id = Object.keys(styles).find(key => url.endsWith(key === 'inventories' ? 'inventory-snapshots.style.json' :
            key === 'damage' ? 'osm-damage-planet.style.json' : key === 'osm' ? 'osm-heritage-planet.style.json' : 'wikidata-heritage.style.json'));
        return {sources:{data:{url:'pmtiles://untrusted.example/archive.pmtiles',attribution:'original'}},
            layers:[{type:'circle',source:'data','source-layer':styles[id][1],paint:{'circle-color':'#123456'}}]};
    }})};
vm.runInNewContext(translations,ctx);
vm.runInNewContext(src,ctx);
const heritage = root.DetectLabHeritage;
const flush = () => new Promise(r => setTimeout(r, 20));
(async () => {
    assert.equal(ids.get('globalHeritageRow').hidden, true);
    for (const country of ['DE','FR','RO']) {
        heritage.select(country);
        assert.equal(ids.get('globalHeritageRow').hidden, country === 'RO');
        assert.equal(doc.getElementById('heritageGlobal-inventories').hidden, country === 'RO');
        assert.equal(ids.get('heritageSubLayers').children.length, country === 'RO' ? 5 : 0);
        if (country === 'DE') {
            const title = doc.getElementById('heritageGlobal-inventories').children[0].children[0];
            assert.equal(title.textContent, 'National and regional inventories');
            assert.equal(title.children.length, 0, 'no secondary language under the name');
        }
        for (const source of heritage.sources) {
            if (country === 'RO' && source.id === 'inventories') {
                assert.equal(JSON.stringify(heritage.filter(source)), JSON.stringify(['==',1,0]));
                continue;
            }
            heritage.toggle(source.id, true);
            await flush();
            const map = heritage.getMap(), layer = map.getLayer('heritage-' + source.id);
            assert(layer, source.id + ' missing for ' + country);
            assert(!map.getSource('heritage-cluster-'+source.id), 'no clustered source');
            assert(!map.getLayer('heritage-'+source.id+'-cluster-bubble'), 'no cluster bubbles');
            if (source.url && source.kind === 'geojson') {
                // UNESCO sites: the GeoJSON itself is the source data.
                assert.equal(map.sources[layer.source].type, 'geojson');
                assert.equal(map.sources[layer.source].data, source.url);
            } else if (source.url) {
                assert.equal(map.sources[layer.source].url, 'pmtiles://' + source.url);
            } else {
                assert.equal(map.sources[layer.source].url, 'pmtiles://https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Heritage/' + source.file);
            }
            assert.equal(layer['source-layer'], source.sourceLayer !== undefined ? source.sourceLayer : (styles[source.id] ? styles[source.id][1] : undefined));
            if (source.url) assert.equal(layer.paint['circle-color'][0], 'match', source.id + ' paints by category expression');
            else assert.equal(layer.paint['circle-color'], '#123456');
            if (source.id === 'osm' || source.id === 'damage') {
                for (const part of ['fill','line']) {
                    const shape = map.getLayer('heritage-' + source.id + '-shape-' + part);
                    assert(shape, source.id + ' missing ' + part + ' at zoom 13');
                    assert.equal(shape.minzoom, 13);
                    assert.equal(JSON.stringify(shape.filter), JSON.stringify(layer.filter));
                    assert.equal(shape['source-layer'], source.id === 'damage' ?
                        (part === 'line' ? 'sharp' : 'shapes') : 'osm_shapes');
                    assert(map.sources[shape.source].url.startsWith('pmtiles://https://dacboefvooxgsngxkavx.supabase.co/'));
                }
            }
            const filter = layer.filter;
            if (source.id === 'inventories') {
                assert.equal(filter[2], country === 'DE' ? 'DEU' : 'FRA');
                assert.equal(filter[1][0], 'upcase');
                assert.equal(filter[1][1][0], 'coalesce');
                assert.equal(filter[1][1][1][1], 'iso3', 'the actual tile field is iso3, not country');
                const evalFilter = props => {
                    const value = props.iso3 ?? props.country ?? '';
                    return value.toUpperCase() === filter[2];
                };
                assert.equal(evalFilter({iso3:country === 'DE' ? 'DEu' : 'FRA'}), true);
                assert.equal(evalFilter({iso3:country === 'DE' ? 'FRA' : 'DEU'}), false);
                assert.equal(evalFilter({}), false);
                assert.equal(evalFilter({country:country === 'DE' ? 'DEU' : 'FRA'}), true);
            }
            else {
                assert.equal(filter[0], 'all');
                assert.equal(filter[2][0], 'within');
                assert.equal(filter[2][1].geometry.coordinates[0][0][0], features[country].geometry.coordinates[0][0][0]);
            }
        }
    }
    heritage.select('DE');
    heritage.toggle('inventories',true);
    await flush();
    const terrain = heritage.snapshot3D();
    assert.equal(terrain.length,6,'all active global sources are passed to terrain');
    for (const group of terrain) {
        assert(group.layers.length);
        for (const layer of group.layers) {
            const spec = layer.sourceSpec;
            if (spec.type === 'geojson') {
                assert(spec.data.includes('unesco-open-sites.geojson'), 'UNESCO sites GeoJSON handed to 3D as data');
            } else if (spec.url.includes('unesco-open-components.pmtiles')) {
                assert(spec.url.startsWith('pmtiles://https://terria-catalog.prod.heritagewatch.ai/exports/'), 'UNESCO components PMTiles URL');
            } else {
                assert(spec.url.startsWith('pmtiles://https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Heritage/'));
            }
            assert(!(spec.url || '').includes('untrusted.example'));
            assert(!String(spec.data || '').includes('untrusted.example'));
            if (group.id.startsWith('unesco')) {
                assert.equal(layer.paint['circle-color'][0], 'match', group.id + ' category colours reach 3D');
            } else {
                assert.equal(layer.paint['circle-color'] || layer.paint['fill-color'] || layer.paint['line-color'],
                    layer.type === 'circle' ? '#123456' : group.id === 'osm' ? '#b45309' : '#b91c1c');
            }
            assert.equal(JSON.stringify(layer.filter),JSON.stringify(heritage.filter(heritage.sources.find(s => s.id === group.id))));
            if (layer.type !== 'circle') assert.equal(layer.minzoom,13);
        }
    }
    let terrainSyncs=0;
    root.DetectLabMap3D={isOpen:()=>true,syncLayers:()=>{terrainSyncs++;}};
    heritage.select('RO');
    assert(terrainSyncs>0,'country change triggers an immediate 3D repaint');
    assert(!heritage.snapshot3D().some(group => group.id === 'inventories'),'RO cannot mirror inventories');
    heritage.select(null);
    assert.equal(heritage.snapshot3D().length,0,'clearing country removes 3D points immediately');
    heritage.select('DE');
    heritage.toggle('wikidata',false);
    assert(!heritage.snapshot3D().some(group => group.id === 'wikidata'),'off layers disappear from 3D');
    heritage.toggle('wikidata',true);
    await flush();
    doc.documentElement.lang = 'de';
    events['detectlab:langchange']();
    assert.equal(doc.getElementById('heritageGlobal-inventories').querySelector('input').attrs['aria-label'], 'Nationale und regionale Inventare');
    assert.equal(ids.get('globalHeritageTitle').textContent, 'Kulturerbe');
    assert.equal(doc.getElementById('heritageGlobal-osm').querySelector('input').attrs['aria-label'], 'OSM');
    const germanTitle = doc.getElementById('heritageGlobal-inventories').children[0].children[0];
    assert.equal(germanTitle.textContent, 'Nationale und regionale Inventare');
    assert.equal(germanTitle.children.length, 0);
    doc.documentElement.lang = 'en';
    events['detectlab:langchange']();
    assert.equal(ids.get('globalHeritageTitle').textContent, 'Heritage');
    // Denmark has one Heritage/Kulturarv header, containing both the global
    // PMTiles rows and the original Danish official-register rows (not copies).
    heritage.select('DK');
    assert.equal(doc.getElementById('heritageGlobal-inventories').children[0].children[0].textContent,
        'National and regional inventories', 'Denmark must not add a Danish translation to English UI');
    assert.equal(ids.get('globalHeritageRow').hidden,false);
    assert(danishGroup.classList.contains('heritage-merged-away'));
    assert.equal(danishBody.parentNode,ids.get('globalHeritageSubLayers'));
    assert.equal(danishBody.children.length,2);
    assert.equal(ids.get('globalHeritageSubLayers').children.length,7);
    // The Danish module rebuilds its panel on a language change.
    const rebuiltGroup = new Element(), rebuiltBody = new Element();
    rebuiltGroup.appendChild(rebuiltBody);
    rebuiltBody.appendChild(new Element());
    ids.set('danishGroup_heritage',rebuiltGroup);
    ids.set('danishHeritageSubLayers',rebuiltBody);
    events['detectlab:danish-panel-built']();
    assert.equal(danishBody.parentNode,null,'old Danish rows must not remain orphaned in Heritage');
    assert.equal(rebuiltBody.parentNode,ids.get('globalHeritageSubLayers'));
    assert.equal(ids.get('globalHeritageSubLayers').children.length,7);
    heritage.select('FR');
    assert.equal(rebuiltBody.parentNode,rebuiltGroup);
    assert(!rebuiltGroup.classList.contains('heritage-merged-away'));
    heritage.select(null);
    for (const source of heritage.sources) {
        const layer = heritage.getMap().getLayer('heritage-' + source.id);
        assert.equal(layer.layout.visibility,'none');
        assert.equal(JSON.stringify(layer.filter),JSON.stringify(['==',1,0]));
        if (source.id === 'osm' || source.id === 'damage') {
            for (const part of ['fill','line']) {
                const shape = heritage.getMap().getLayer('heritage-' + source.id + '-shape-' + part);
                assert.equal(shape.layout.visibility,'none');
                assert.equal(JSON.stringify(shape.filter),JSON.stringify(['==',1,0]));
            }
        }
    }
    assert(calls.length > 12, 'changing country must call setFilter on existing layers');
    console.log('Heritage country filters, source URLs, styles and Romania controls: OK');
})().catch(e => { console.error(e); process.exitCode = 1; });
