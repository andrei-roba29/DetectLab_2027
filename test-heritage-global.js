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
assert(!src.includes('terria-catalog.prod.'));
class Element {
    constructor() { this.children = []; this.attrs = {}; this.classList = { toggle() {}, remove() {} }; this.hidden = false; }
    appendChild(child) { if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1); this.children.push(child); child.parent = this; return child; }
    append(...children) { children.forEach(c => this.appendChild(c)); }
    addEventListener(type, fn) { this['on' + type] = fn; }
    setAttribute(k, v) { this.attrs[k] = v; }
    querySelector(q) { return q === 'input' ? this.children[0]?.children[1]?.children[0] : this.children.find(c => c.className === 'heritage-global-status'); }
}
const ids = new Map(['globalHeritageRow','heritageSubLayers','globalHeritageSubLayers','globalHeritageExpand'].map(k => [k,new Element()]));
const events = {};
ids.set('globalHeritageTitle', new Element());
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
    addSource(id, data) { this.sources[id] = data; }
    getSource(id) { return this.sources[id]; }
    addLayer(layer) { this.layers[layer.id] = layer; }
    getLayer(id) { return this.layers[id]; }
    getStyle() { return {layers:Object.values(this.layers)}; }
    setFilter(id, value) { calls.push([id,value]); this.layers[id].filter = value; }
    setLayoutProperty(id, _, value) { this.layers[id].layout.visibility = value; }
    resize(){} jumpTo(){} project(){ return {x:0,y:0}; }
}
const gl = {Map:MockMap,addProtocol(){}}, root = {
    _dlMap:leaflet, maplibregl:gl, pmtiles:{Protocol:class { tile() {} }},
    DetectLabGlobeGate:{getCountryFeature: iso => features[iso]},
    L:{popup() { throw Error('No popup expected'); }}
};
const ctx = {window:root,document:doc,Number,Promise,console,
    fetch:async url => ({ok:true,json:async () => {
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
        assert.equal(ids.get('heritageSubLayers').children.length, country === 'RO' ? 3 : 0);
        if (country === 'DE') {
            const titleWrap = doc.getElementById('heritageGlobal-inventories').children[0].children[0];
            assert.equal(titleWrap.children[0].textContent, 'National and regional inventories');
            assert.equal(titleWrap.children[1].textContent, 'Nationale und regionale Inventare');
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
            assert.equal(map.sources[layer.source].url, 'pmtiles://https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Heritage/' + source.file);
            assert.equal(layer['source-layer'], styles[source.id][1]);
            assert.equal(layer.paint['circle-color'], '#123456');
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
    doc.documentElement.lang = 'de';
    events['detectlab:langchange']();
    assert.equal(doc.getElementById('heritageGlobal-inventories').querySelector('input').attrs['aria-label'], 'Nationale und regionale Inventare');
    assert.equal(ids.get('globalHeritageTitle').textContent, 'Kulturerbe');
    assert.equal(doc.getElementById('heritageGlobal-osm').querySelector('input').attrs['aria-label'], 'OSM');
    doc.documentElement.lang = 'en';
    events['detectlab:langchange']();
    assert.equal(ids.get('globalHeritageTitle').textContent, 'Heritage');
    heritage.select(null);
    for (const source of heritage.sources) {
        const layer = heritage.getMap().getLayer('heritage-' + source.id);
        assert.equal(layer.layout.visibility,'none');
        assert.equal(JSON.stringify(layer.filter),JSON.stringify(['==',1,0]));
    }
    assert(calls.length > 12, 'changing country must call setFilter on existing layers');
    console.log('Heritage country filters, source URLs, styles and Romania controls: OK');
})().catch(e => { console.error(e); process.exitCode = 1; });
