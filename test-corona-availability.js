/* CORONA row availability follows real pass geometry, country and viewport. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ctx={window:null,L:{},console};ctx.window=ctx;
vm.runInNewContext(fs.readFileSync('js/corona-coverage-layer.js','utf8'),ctx);
const available=ctx.CoronaCoverage.intersects;
const polygon=coords=>({type:'Feature',geometry:{type:'Polygon',coordinates:coords}});
const rectangle=(w,s,e,n)=>[[w,s],[e,s],[e,n],[w,n],[w,s]];
const country=polygon([rectangle(0,0,4,4)]);
const foreign=polygon([rectangle(5,5,8,8)]);
const diamond=[[0,2],[2,4],[4,2],[2,0],[0,2]];
const view=(west,south,east,north)=>({getWest:()=>west,getSouth:()=>south,getEast:()=>east,getNorth:()=>north});
assert.equal(available(view(1,1,3,3),country,[diamond]),true,'real pass intersects country and view');
assert.equal(available(view(0,0,0.5,0.5),country,[diamond]),false,'bbox corner outside diagonal pass');
assert.equal(available(view(1,1,3,3),foreign,[diamond]),false,'no foreign country without a pass');
assert.equal(available(null,foreign,[diamond]),false,'country filter uses real outline');
assert.equal(available(null,country,[diamond]),true);
assert.equal(available(view(1,1,3,3),null,[diamond]),false,'no country feature fails closed');
assert.equal(available(view(1,1,3,3),country,[]),false,'catalogue not loaded fails closed');
const withHole=polygon([rectangle(0,0,8,8),rectangle(1,1,3,3)]);
assert.equal(available(null,withHole,[rectangle(1.2,1.2,2.8,2.8)]),false,'country holes excluded');
const strip=[rectangle(0,0,10,1)];
const westCountry=polygon([rectangle(0,0,2,2)]);
assert.equal(available(view(8,0,10,1),westCountry,strip),false,
    'pass meets the view and country in disjoint regions: do not show');
assert.equal(available(view(1,0,2,1),westCountry,strip),true);
assert.equal(available(view(1,0,2,1),country,undefined),false);
// A built-in raster fallback supplies only guessed bounding rectangles;
// availability must use the actual KML outlines rather than those boxes.
const fallback={window:null,L:{},console,
    CoronaAtlas:{loadCatalog:()=>Promise.resolve({source:'fallback',blocks:[{rings:[rectangle(0,0,10,10)]}]})},
    fetch:()=>Promise.resolve({ok:true,text:()=>Promise.resolve(
        '<coordinates>1,45 2,45 2,46 1,46 1,45</coordinates>')})};
fallback.window=fallback;
vm.runInNewContext(fs.readFileSync('js/corona-coverage-layer.js','utf8'),fallback);
fallback.CoronaCoverage.load().then(rings=>{
    assert.equal(rings.length,1);
    assert.equal(fallback.CoronaCoverage.getSource(),'kml');
    assert.equal(fallback.CoronaCoverage.intersects(view(8,8,9,9),country),false);
    console.log('CORONA footprint × country × viewport geometry (including holes): OK');
}).catch(e=>{console.error(e);process.exitCode=1;});
