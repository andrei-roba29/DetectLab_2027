/* The new Heritage vector points follow the Leaflet tile CSS animation,
 * rather than jumping their MapLibre camera ahead of the tiles. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('js/heritage-global.js','utf8');
const code = source.slice(source.indexOf('    var zoomAnimating = false'),source.indexOf('    function loadSDK()'));
assert(code.includes('function animateCamera'));
const handlers={}, frames=[];
let center={lng:10,lat:50},zoom=7,resizeCount=0;
const size={x:800,y:600};
const leaflet={getCenter:()=>center,getZoom:()=>zoom,getSize:()=>size,
    getZoomScale:(to,from)=>Math.pow(2,to-from),
    on:(names,fn)=>names.split(/\s+/).forEach(name=>handlers[name]=fn)};
const map={camera:{lng:10,lat:50,zoom:6},jumps:[],resize(){resizeCount++;},
    jumpTo(opts){this.jumps.push(opts);this.camera={lng:opts.center[0],lat:opts.center[1],zoom:opts.zoom};},
    project(coords){const factor=Math.pow(2,this.camera.zoom+1)*20;
        return {x:400+(coords[0]-this.camera.lng)*factor,y:300-(coords[1]-this.camera.lat)*factor};}};
const container={style:{transform:'',transition:''}};
const root={requestAnimationFrame:cb=>frames.push(cb)};
const ctx={map,container,leaflet,root,Number};
vm.runInNewContext(code,ctx);
ctx.syncCamera();
assert.equal(map.jumps.length,1);
const site=[11,50.5],before=map.project(site);
function transformed(style,p) {
    const match=style.match(/translate3d\(([-\d.]+)px,([-\d.]+)px,0\) scale\(([-\d.]+)\)/);
    assert(match,'CSS transform during zoom');
    const dx=+match[1],dy=+match[2],scale=+match[3];
    return {x:400+(p.x-400)*scale+dx,y:300+(p.y-300)*scale+dy};
}
function expected(site,targetCenter,targetZoom) {
    const factor=Math.pow(2,targetZoom)*20;
    return {x:400+(site[0]-targetCenter.lng)*factor,
        y:300-(site[1]-targetCenter.lat)*factor};
}
ctx.zoomAnimating=true; // Leaflet zoomstart
let target={lng:12,lat:49};
ctx.animateCamera(target,8,false);
assert.equal(container.style.transition,'transform 0.25s cubic-bezier(0,0,0.25,1)',
    'overlay outside the map-pane must supply Leaflet zoom easing itself');
ctx.syncCamera(); // Leaflet move event during transition must not jump MapLibre
assert.equal(map.jumps.length,1,'camera stays frozen through CSS zoom');
let actual=transformed(container.style.transform,before),wanted=expected(site,target,8);
assert(Math.abs(actual.x-wanted.x)<1e-8 && Math.abs(actual.y-wanted.y)<1e-8,
    'a point follows the target tile transform even when zooming around a new centre');
zoom=8;center=target;ctx.settleCamera();
assert.equal(map.jumps.length,2);
assert.equal(container.style.transform,'');
assert.equal(map.camera.zoom,7,'MapLibre zoom remains Leaflet zoom minus one');
assert.equal(container.style.transition,'none','no reverse animation at zoomend');
frames.shift()(); assert.equal(container.style.transition,'');
// Pinch: continuous fractional zoom changes should not use an easing delay.
const pinchStart=map.project(site);
target={lng:12.25,lat:49.25};
ctx.animateCamera(target,8.5,true);
actual=transformed(container.style.transform,pinchStart);wanted=expected(site,target,8.5);
assert(Math.abs(actual.x-wanted.x)<1e-8 && Math.abs(actual.y-wanted.y)<1e-8);
assert.equal(container.style.transition,'none');
zoom=8.5;center=target;ctx.settleCamera();frames.shift()();
center={lng:13,lat:49};ctx.syncCamera();
assert.equal(map.camera.lng,13,'ordinary pan still follows Leaflet');
assert(resizeCount>=3);
const html=fs.readFileSync('index.html','utf8');
const sw=fs.readFileSync('sw.js','utf8');
assert(!html.includes('js/heritage-clusters.js'));
assert(!sw.includes('js/heritage-clusters.js'));
assert(!source.includes('heritage-cluster-'));
console.log('Heritage: individual points and zoom/pinch camera alignment: OK');
