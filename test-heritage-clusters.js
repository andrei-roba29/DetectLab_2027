/* Country-safe viewport clustering: mock MapLibre tile data and Leaflet camera. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const root = {setTimeout,clearTimeout};
vm.runInNewContext(fs.readFileSync('js/heritage-clusters.js','utf8'), {window:root, Set, Number});
const {attach,_test} = root.DetectLabHeritageClusters;
const border = {type:'Feature',geometry:{type:'Polygon',coordinates:[[[0,0],[10,0],[10,10],[0,10],[0,0]],[[4,4],[6,4],[6,6],[4,6],[4,4]]]}};
assert(_test.inCountry([2,2],border));
assert(!_test.inCountry([5,5],border));
assert(!_test.inCountry([11,2],border));
const f = (x,y,properties) => ({type:'Feature',geometry:{type:'Point',coordinates:[x,y]},properties});
const tiles = {wikidata:[f(2,2,{qid:'Q1'}),f(2,2,{qid:'Q1'}),f(5,5,{qid:'Q2'}),f(11,2,{qid:'Q3'}),f(3,3,{qid:'Q4'})],
    inventories:[f(2,2,{rid:'A',iso3:'DEu'}),f(3,3,{rid:'B',iso3:'FRA'}),f(4,2,{rid:'C'})]};
const layers = {}, sources = {}, events = {}, leafEvents = {}, paints = {};
const map = {
    addSource(id,config) { sources[id] = {config, data:null, setData(data) { this.data = data; }}; },
    getSource(id) { return sources[id]; }, addLayer(layer) { layers[layer.id]=layer; },
    setLayoutProperty(id,key,val) { layers[id].layout[key]=val; },
    setPaintProperty(id,key,val) { paints[id+':'+key]=val; },
    on(type,handler) { events[type]=handler; },
    project() { return {x:1,y:1}; },
    queryRenderedFeatures() { return [f(2,2,{point_count:3})]; },
    querySourceFeatures(id) { return tiles[id.replace('heritage-source-','')] || []; }
};
let zoom=7, iso='DE', jumped=null;
const leaflet = {getZoom:()=>zoom, getBounds:()=>({getWest:()=>0,getEast:()=>10,getSouth:()=>0,getNorth:()=>10}),
    on(type,cb) { leafEvents[type]=cb; }, setView(point,z) { jumped=z; }};
const active={wikidata:true,inventories:true};
const sourcesList=[{id:'wikidata'},{id:'inventories'}];
const handler=attach(map,leaflet,sourcesList,active,()=>iso,()=>border,()=>({DE:'DEU',FR:'FRA'})[iso]);
for (const source of sourcesList) {
    const id='heritage-'+source.id;
    layers[id]={id,paint:{'circle-color':'#a00','circle-opacity':0.7,'circle-stroke-opacity':0.4}};
    handler.ensure(source,{id,'source-layer':source.id,paint:layers[id].paint});
    assert.equal(sources['heritage-cluster-'+source.id].config.cluster,true);
    assert.equal(sources['heritage-cluster-'+source.id].config.clusterMaxZoom,10);
}
handler.refresh();
assert.equal(sources['heritage-cluster-wikidata'].data.features.length,2,'dedup + strict polygon/hole');
assert.equal(sources['heritage-cluster-inventories'].data.features.length,1,'ISO3 fail closed');
assert.equal(paints['heritage-wikidata:circle-opacity'],0);
leafEvents.click({latlng:{lat:2,lng:2}});
assert.equal(jumped,9,'click expands groups');
iso='FR'; handler.clear();
assert.equal(sources['heritage-cluster-wikidata'].data.features.length,0,'old country cleared immediately');
handler.refresh();
assert.equal(sources['heritage-cluster-inventories'].data.features.length,1,'new country only');
active.inventories=false; handler.sync();
assert.equal(sources['heritage-cluster-inventories'].data.features.length,0);
zoom=11; handler.sync();
assert.equal(layers['heritage-wikidata-cluster-bubble'].layout.visibility,'none');
assert.equal(paints['heritage-wikidata:circle-opacity'],0.7,'restore supplied point opacity');
assert.equal(paints['heritage-wikidata:circle-stroke-opacity'],0.4);
console.log('Heritage clusters, country boundaries, tiles, switching, click and zoom: OK');
