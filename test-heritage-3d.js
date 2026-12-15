/* 3D terrain mirrors the live global Heritage vector layers, not a 2D screenshot. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const terrain = fs.readFileSync('js/map3d-terrain.js','utf8');
const code = terrain.slice(terrain.indexOf('    function syncGlobalHeritage()'),terrain.indexOf('    function syncLayers()',terrain.indexOf('    function syncGlobalHeritage()')));
const map={sources:{},layers:{},moves:[],filters:[],
    getStyle(){return {sources:this.sources,layers:Object.values(this.layers)};},
    getSource(id){return this.sources[id];},getLayer(id){return this.layers[id];},
    addSource(id,spec){this.sources[id]=spec;},removeSource(id){delete this.sources[id];},
    addLayer(spec){assert(this.sources[spec.source]);this.layers[spec.id]=spec;},
    removeLayer(id){delete this.layers[id];},
    setFilter(id,filter){this.filters.push([id,filter]);this.layers[id].filter=filter;},
    setLayoutProperty(id,key,value){this.layers[id].layout[key]=value;},
    moveLayer(id){this.moves.push(id);}};
const archive='pmtiles://https://dacboefvooxgsngxkavx.supabase.co/storage/v1/object/public/Heritage/wikidata-heritage.pmtiles';
let filter=['within',{type:'Polygon',coordinates:[[[1,1],[2,1],[2,2],[1,1]]]}];
const point={id:'m3d-heritage-wikidata',source:'m3d-heritage-source-wikidata',
    sourceSpec:{type:'vector',url:archive,attribution:'© Wikidata contributors (CC0-1.0)'},
    type:'circle','source-layer':'wikidata',paint:{'circle-color':'#123456'},layout:{},filter};
const root={DetectLabHeritage:{snapshot3D:()=>[{id:'wikidata',credit:'© Wikidata contributors (CC0-1.0)',layers:[point]}]}};
const context={map,root};vm.runInNewContext(code,context);
context.syncGlobalHeritage();
assert.equal(map.getSource(point.source).url,archive);
assert.equal(map.getLayer(point.id)['source-layer'],'wikidata');
assert.equal(map.getLayer(point.id).paint['circle-color'],'#123456');
assert.deepEqual(map.moves,[point.id]);
context.syncGlobalHeritage();
assert.equal(Object.keys(map.sources).length,1,'repeated sync is idempotent');
filter=['==',1,0];point.filter=filter;
context.syncGlobalHeritage();
assert.equal(map.filters.length,2,'switching country updates the live 3D country filter');
assert.deepEqual(map.getLayer(point.id).filter,filter);
root.DetectLabHeritage.snapshot3D=()=>[];
context.syncGlobalHeritage();
assert(!map.getLayer(point.id) && !map.getSource(point.source),'switch off/country clear removes source and layer');
root.DetectLabHeritage.snapshot3D=()=>[{id:'wikidata',layers:[point]}];
context.syncGlobalHeritage();
assert(map.getLayer(point.id),'a style rebuild can recreate the terrain overlay');
assert(terrain.includes('try { syncGlobalHeritage(); }'),'heritage joins the 3D sync lifecycle');
assert(terrain.includes('try { applyDeck(p); }') && terrain.indexOf('try { syncGlobalHeritage(); }') > terrain.indexOf('try { applyDeck(p); }'),
    'heritage is placed above the mirrored deck inside the 3D canvas');
console.log('Heritage 3D: PMTiles terrain layers, country filters, toggles and re-entry: OK');
