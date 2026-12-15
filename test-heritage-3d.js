/* 3D terrain mirrors the live global Heritage vector layers, not a 2D screenshot. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const terrain = fs.readFileSync('js/map3d-terrain.js','utf8');
const between = (from,to) => terrain.slice(terrain.indexOf(from),terrain.indexOf(to,terrain.indexOf(from)));
assert(terrain.includes('    function syncGlobalHeritage()') && terrain.includes('    function restack(order, toTop) {'),
    'the viewer still defines syncGlobalHeritage and restack');
/* syncGlobalHeritage orders its layers through restack() — moveLayer only when
 * the order really differs — so both functions are evaluated together here. */
const code = between('    function syncGlobalHeritage()','    function syncLayers()') +
    between('    function restack(order, toTop) {','    function applyDeck(p) {');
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
/* The SDK path: with getLayersOrder() a layer is moved only when it is out of
 * place. Every moveLayer marks the style changed, and that makes MapLibre drop
 * all draped terrain tiles — so a steady-state sync must touch nothing. */
const ordered=[];
const liveMap={moves:[],
    getStyle(){return {sources:{},layers:ordered.map(id=>({id}))};},
    getSource(){return undefined;},getLayer(id){return ordered.includes(id)?{id}:undefined;},
    addSource(){},removeSource(){},
    removeLayer(id){const i=ordered.indexOf(id);if(i>=0)ordered.splice(i,1);},
    addLayer(spec){ordered.push(spec.id);},
    setFilter(){},getLayoutProperty(){return 'visible';},setLayoutProperty(){},
    getLayersOrder(){return ordered.slice();},
    moveLayer(id,before){const i=ordered.indexOf(id);if(i>=0)ordered.splice(i,1);
        const j=before?ordered.indexOf(before):-1;
        if(j>=0)ordered.splice(j,0,id);else ordered.push(id);liveMap.moves.push(id);}};
const liveCtx={map:liveMap,root:{DetectLabHeritage:{snapshot3D:()=>[{id:'wikidata',layers:[point]}]}}};
vm.runInNewContext(code,liveCtx);
liveCtx.syncGlobalHeritage();
assert.deepEqual(ordered,[point.id],'a freshly added heritage layer is already on top');
assert.deepEqual(liveMap.moves,[],'nothing is moved when the layer is where it belongs');
ordered.push('m3d-2d-2d.9');            /* a mirrored deck layer lands above it */
liveCtx.syncGlobalHeritage();
assert.deepEqual(ordered,['m3d-2d-2d.9',point.id],'heritage goes back above the mirrored deck');
assert.deepEqual(liveMap.moves,[point.id],'and is moved exactly once');
liveCtx.syncGlobalHeritage();
assert.deepEqual(liveMap.moves,[point.id],'a repeated sync moves nothing (no flicker)');
assert(terrain.includes('try { syncGlobalHeritage(); }'),'heritage joins the 3D sync lifecycle');
assert(terrain.includes('try { applyDeck(p); }') && terrain.indexOf('try { syncGlobalHeritage(); }') > terrain.indexOf('try { applyDeck(p); }'),
    'heritage is placed above the mirrored deck inside the 3D canvas');
console.log('Heritage 3D: PMTiles terrain layers, country filters, toggles and re-entry: OK');
