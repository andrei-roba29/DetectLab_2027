'use strict';
// Real TRAIN UI -> real provider -> real pipeline -> real worker, mocked network.
// Only Leaflet rendering and TIFF decoding are faked. No live services or database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const {JSDOM} = createRequire(path.join(__dirname,'tools/apm-test/package.json'))('jsdom');
const read = p=>fs.readFileSync(path.join(__dirname,p),'utf8');
const fixture = require('./test/fixtures/romania-sites.synthetic.json');
const scripts=['apm-core','apm-raster','apm-heatmap','apm-sites','apm-providers','romania-periods.config','hoards.config','apm-hoards','apm-hoard-provider','apm-hoard-scale','apm-romania-sites',
    'ariadne/ariadne.config','ariadne/ariadne-tiles','ariadne/ariadne-parse','ariadne/ariadne-query','ariadne/ariadne-upstream','ariadne/ariadne-provider',
    'apm-site-merge','apm-dare-sites','apm-outside-sites','apm-i18n','apm-train-cache','apm-pipeline','apm-loading-preview','apm-run-overlay','apm-ui'];
const wcs='<wcs:Capabilities><wcs:ServiceMetadata><wcs:formatSupported>image/tiff</wcs:formatSupported><wcs:Extension><wcs:crsSupported>http://www.opengis.net/def/crs/EPSG/0/4326</wcs:crsSupported></wcs:Extension><wcs:MaxPixels>4000000</wcs:MaxPixels></wcs:ServiceMetadata><wcs:Contents><wcs:CoverageSummary><wcs:CoverageId>DEM_v11</wcs:CoverageId></wcs:CoverageSummary></wcs:Contents></wcs:Capabilities>';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
// geohash-7 encoder: the portal answers a small box with a grid of these keys.
function geohash(lat,lon,precision=7){
    const B='0123456789bcdefghjkmnpqrstuvwxyz';let even=true,bit=0,ch=0,out='',la=[-90,90],lo=[-180,180];
    while(out.length<precision){
        const r=even?lo:la,m=(r[0]+r[1])/2;const up=even?lon>=m:lat>=m;
        if(up)r[0]=m;else r[1]=m;
        ch=(ch<<1)|(up?1:0);even=!even;
        if(++bit===5){out+=B[ch];bit=0;ch=0;}
    }
    return out;
}
async function until(fn,label){for(let i=0;i<1000;i++){if(fn())return;await delay(10);}throw Error('Timeout: '+label);}
// Minimal 2D context so the preview widget can draw; jsdom ships none.
function canvas2d(){
    const noop=()=>{};
    return {clearRect:noop,fillRect:noop,strokeRect:noop,beginPath:noop,closePath:noop,moveTo:noop,lineTo:noop,arc:noop,
        fill:noop,stroke:noop,save:noop,restore:noop,rect:noop,clip:noop,setLineDash:noop,setTransform:noop,fillText:noop,
        measureText:()=>({width:40}),canvas:{width:320,height:132},fillStyle:'',strokeStyle:'',lineWidth:1,font:'10px sans-serif',textAlign:'left'};
}
function harness(mode='ok', opts={}) {
    const dom=new JSDOM('<body><div class="map-frame"></div></body>',{url:'https://detectlab.example',runScripts:'outside-only'});
    const w=dom.window,requests=[],events={},ops=[],panes={};let completed,runError,params;
    w.localStorage.setItem('detectlab_lang','en');w._dlIsPremium=()=>true;
    w.matchMedia=()=>({matches:false});w.scrollTo=()=>{};
    const layer=()=>({addTo(){return this;},setStyle(){},setOpacity(){},eachLayer(){},bindPopup(){},on(){}});
    w.L={circleMarker:layer,circle:layer,geoJSON:layer,layerGroup:layer};
    w.map={on:(name,fn)=>events[name]=fn,off:name=>delete events[name],removeLayer(){},getContainer:()=>w.document.body,getPane:n=>panes[n],createPane:n=>(panes[n]={style:{}})};
    const sampleName=fixture[0].attributes.NUMESIT;
    const rows=Array.from({length:40},(_,i)=>({object_id:i+1,lat:46.6+(i%8)*.035,lon:24.8+Math.floor(i/8)*.05,name:sampleName,siruta:'100',coord_flag:'DA'}));
    rows[1] = Object.assign({},rows[1],{lat:rows[0].lat,lon:rows[0].lon,name:fixture[8].attributes.NUMESIT});
    const network=async(url)=>{
        requests.push(url);
        const u=new URL(url);
        if(u.host==='project.supabase.example') {
            if(u.pathname.endsWith('apm_hoards_within')) {
                if(mode==='hoardsMany') return {data:{rows:Array.from({length:14},(_,i)=>({id:'h'+i,lat:46.75+i*0.0008,lon:25+i*0.0004,position_class:'exact',period_groups:[]})),usable:14,total_in_area:14,truncated:false,period_counts:{}}};
                if(mode==='approximate') return {data:{rows:[],usable:3,total_in_area:3,truncated:false,period_counts:{},approximate_available:12,excluded_approximate:12}};
                return {data:{rows:Array.from({length:9},(_,i)=>({id:String(i),lat:46.75,lon:25,position_class:'exact',period_groups:[]})),usable:9,total_in_area:9,truncated:false,period_counts:{}}};
            }
            if(mode==='error')return {data:null,error:{message:'not authorised'}};
            return {data:{rows,total_in_area:40,excluded_approximate:0,excluded_unknown_coord:0,excluded_geometry:0,truncated:false},error:null};
        }
        if(u.host==='imperium.ahlfeldt.se') {
            if(mode==='outsideMany'){
                const many=Array.from({length:14},(_,i)=>({type:'Feature',id:'m'+i,
                    geometry:{type:'Point',coordinates:[10.0+(i%5)*0.03,51.0+Math.floor(i/5)*0.03]},
                    properties:{name:'Place '+i,numType:12}}));
                const body={type:'FeatureCollection',features:many};
                return {ok:true,status:200,headers:{get:()=>'application/json'},text:async()=>JSON.stringify(body),json:async()=>body};
            }
            const features=[
                {type:'Feature',id:'d1',geometry:{type:'Point',coordinates:[10.0,51.0]},properties:{name:'Gotinga',numType:12}},
                {type:'Feature',id:'d2',geometry:{type:'Point',coordinates:[10.1,51.05]},properties:{name:'Settling',numType:11}},
                {type:'Feature',id:'d3',geometry:{type:'Point',coordinates:[10.0,51.4]},properties:{name:'Far place',numType:13}},
                {type:'Feature',id:'d4',geometry:{type:'Point',coordinates:[10.05,51.02]},properties:{name:'A fort',numType:18}}
            ];
            const body={type:'FeatureCollection',features};
            return {ok:true,status:200,headers:{get:()=>'application/json'},text:async()=>JSON.stringify(body),json:async()=>body};
        }
        if(u.host==='portal.ariadne-infrastructure.eu') {
            const hit=(id,name,lat,lon)=>({id,data:{title:{text:name},resourceType:'Site/monument',
                ariadneSubject:[{prefLabel:'Site/monument'}],spatial:[{geopoint:{lat,lon}}]}});
            if(mode==='outsideMany') return {ok:true,status:200,headers:{get:()=>'application/json'},text:async()=>JSON.stringify({hits:[
                hit('b1','Place 0',51.0001,10.0001),
                hit('b2','Place 3',51.0002,10.0902)
            ],total:{value:2},aggregations:{}})};
            if(mode==='outsideGrid'){
                // The portal answered a small box with its 152 m density grid and no hits
                // at all — the case that used to make ARIADNE disappear without a word.
                const buckets=[];
                for(let i=0;i<24;i++) buckets.push({key:geohash(51.0+(i%5)*0.003,10.0+Math.floor(i/5)*0.003),doc_count:2+i});
                return {ok:true,status:200,headers:{get:()=>'application/json'},text:async()=>JSON.stringify({
                    hits:[],total:{value:buckets.reduce((n,b)=>n+b.doc_count,0)},
                    aggregations:{geogridCentroid:{grids:{doc_count:buckets.reduce((n,b)=>n+b.doc_count,0),buckets}}}})};
            }
            if(mode==='outsideEmpty') return {ok:true,status:200,headers:{get:()=>'application/json'},text:async()=>JSON.stringify({hits:[],total:{value:0},aggregations:{}})};
            return {ok:true,status:200,headers:{get:()=>'application/json'},text:async()=>JSON.stringify({hits:[
                hit('a1','Gotinga',51.0005,10.0005),
                hit('a2','Other place',51.02,9.98)
            ],total:{value:2},aggregations:{}})};
        }
        if(u.host==='overpass-api.de') return {ok:true,status:200,headers:{get:()=> 'application/json'},json:async()=>({elements:[]})};
        assert.equal(u.host,'image.discomap.eea.europa.eu','unexpected host: '+url);
        if(url.includes('GetCapabilities'))return {ok:true,status:200,text:async()=>wcs,headers:{get:()=> 'text/xml'}};
        if(url.includes('GetCoverage')) {
            const dims=u.searchParams.get('scalesize').match(/i\((\d+)\),j\((\d+)\)/);
            return {ok:true,status:200,headers:{get:()=> 'image/tiff'},arrayBuffer:async()=>({byteLength:8,w:+dims[1],h:+dims[2]})};
        }
        return {ok:true,status:200,headers:{get:()=> 'application/json'},json:async()=>url.includes('/query?') ?
            {type:'FeatureCollection',features:[]} : {layers:[{id:5,name:'Strahler 3',parentLayerId:4}]}};
    };
    w.fetch=network;
    // This is the existing app client surface. Any table read is a hard failure.
    w.supabaseClient={rpc:(name,args)=>{
        assert(['apm_sites_within','apm_hoards_within'].includes(name));assert(args.p_radius_km<=(name==='apm_sites_within'?50:150));
        return network('https://project.supabase.example/rest/v1/rpc/'+name);
    },from(){throw Error('Direct table read forbidden');}};
    // jsdom has no 2D canvas: opt in when the widget itself is under test.
    w.HTMLCanvasElement.prototype.getContext=opts.canvas?function(){return canvas2d();}:function(){return null;};
    w.GeoTIFF={fromArrayBuffer:async buf=>({getImage:async()=>({getWidth:()=>buf.w,getHeight:()=>buf.h,getGDALNoData:()=>null,
        readRasters:async()=>Float32Array.from({length:buf.w*buf.h},(_,i)=>200+(i%buf.w)*30+15*Math.sin(Math.floor(i/buf.w)/3))})})};
    w.Worker=class {
        constructor(){
            const ctx={console,setTimeout,clearTimeout,performance,Float32Array,Float64Array,Uint8Array,Int32Array,Uint32Array,Uint8ClampedArray,Map,Set,Math,Promise};
            ctx.self=ctx;ctx.postMessage=m=>queueMicrotask(()=>this.onmessage({data:m}));
            ctx.importScripts=(...files)=>files.forEach(f=>vm.runInContext(read(path.normalize('js/apm-next/'+f.split('?')[0])),ctx,{filename:f}));
            vm.createContext(ctx);vm.runInContext(read('js/apm-next/apm-worker.js'),ctx);this.ctx=ctx;
        }
        postMessage(m){ops.push(m.op);this.ctx.onmessage({data:m});}
        terminate(){}
    };
    // The REAL protection mask is loaded. Legacy heritage loaders must never run.
    w._loadLocalLayerData=()=>{throw Error('Legacy heritage download forbidden during TRAIN');};
    // A cold UAT cache backed by free-land tiles; the real mask must load them.
    let uatRequests = 0;
    w._uatGetTile=async()=>{uatRequests++;return {data:new Uint8ClampedArray([0,0,0,255]),size:1};};
    w.eval(read('js/archeo-potential.js'));
    for(const s of scripts)w.eval(read('js/apm-next/'+s+'.js'));
    w.DetectLabApmUi.init();w.DetectLabApmUi.setEnabled(true);
    w.DetectLabApmProviders.CONFIG.euDem.nominalResM=1000; // keep synthetic test raster small
    w.DetectLabApmHeatmap.createLayer=layer;
    const real=w.DetectLabApmPipeline.runTrain;
    w.DetectLabApmPipeline.runTrain=(session,p)=>{
        params=p;p.bgCount=100;p.minSlopeDeg=0;
        return real(session,p).then(r=>{completed=r;return r;},e=>{runError=e;throw e;});
    };
    const clickText=text=>{const b=[...w.document.querySelectorAll('button')].find(b=>b.textContent.trim()===text);assert(b,'button '+text);b.click();};
    const pick=async(lat,lon)=>{
        w.document.querySelectorAll('.apm-tab')[1].click();
        w.document.querySelector('.apm-btn.apm-wide').click();
        assert(events.click,'map picker active');events.click({latlng:{lat,lng:lon}});
        await until(()=>!w.document.querySelector('.apm-status').textContent.includes('Loading exact-position'),'site loading');
    };
    return {w,dom,requests,ops,pick,clickText,get completed(){return completed;},get runError(){return runError;},get params(){return params;},get uatRequests(){return uatRequests;}};
}
(async()=>{
    const h=harness();
    try {
        await h.pick(46.75,25);
        assert.equal(h.requests.length,1);
        assert.equal(h.w.document.querySelector('.apm-period-picker').value,'all','All periods default');
        assert.match(h.w.document.querySelector('.apm-train').textContent,/Total records in the area: 40/);
        h.w.document.querySelector('.apm-primary').click();
        await until(()=>h.completed||h.runError,'real TRAIN completion');
        if(h.runError)throw h.runError;
        assert.equal(h.completed.mode,'train');
        assert.equal(h.completed.diagnostics.sitesUsed,40,'distinct names at identical positions survive the entire training pipeline');
        assert(h.ops.includes('train')&&h.ops.includes('score'),'real worker fitted and scored');
        assert(h.uatRequests > 0, 'TRAIN loads exclusion tiles on a cold cache');
        assert(h.completed.scoreStats.cells > 0 && h.completed.heatmap.rgba.some((v,i)=>i%4===3 && v>0), 'TRAIN produces visible heat');
        assert.equal(h.requests.filter(u=>u.includes('/rpc/apm_sites_within')).length,1);
        assert(h.requests.some(u=>u.includes('GetCoverage'))&&h.requests.some(u=>u.includes('EUHydro')));
        assert(h.requests.every(u=>['project.supabase.example','image.discomap.eea.europa.eu','overpass-api.de'].includes(new URL(u).host)), JSON.stringify(h.requests));
        console.log('PASS Romania TRAIN: real UI/provider/pipeline/worker completed; site-data calls = [Supabase apm_sites_within]; other requests = existing DEM/hydro only; no legacy heritage download.');
    } finally {h.dom.window.close();}
    const out=harness();
    try {
        await out.pick(51,10);
        await until(()=>/outside Romania/.test(out.w.document.querySelector('.apm-status').textContent),'outside load');
        const status=out.w.document.querySelector('.apm-status').textContent;
        assert(out.requests.some(u=>u.includes('imperium.ahlfeldt.se')),'DARE is asked');
        assert(out.requests.some(u=>u.includes('portal.ariadne-infrastructure.eu')),'ARIADNE is asked');
        assert.equal(out.requests.filter(u=>u.includes('supabase')).length,0,'no Romania database is touched');
        assert.match(status,/4 site\)?\(s\)? outside Romania/,'both catalogues merged into one list: '+status);
        assert.match(status,/DARE 3 \+ ARIADNE 2/,'each source is named with its own count: '+status);
        assert.match(status,/1 place\(s\) are attested by both/,'the overlap is stated: '+status);
        const file=out.w.document.querySelector('input[type=file]');assert(!file.parentElement.hidden);
        assert(!out.requests.some(u=>u.startsWith('https://project.supabase.example')),'no Romania RPC outside Romania');
        const csv='latitude,longitude,type,positionAccuracy\n'+Array.from({length:12},(_,i)=>`${51+i*.001},10,settlement,5`).join('\n');
        Object.defineProperty(file,'files',{value:[{name:'local.csv',text:async()=>csv}]});file.dispatchEvent(new out.w.Event('change'));
        await until(()=>out.w.document.querySelector('.apm-status').textContent.includes('CSV selected explicitly'),'CSV upload');
        assert(!out.w.document.querySelector('.apm-primary').disabled);
        const beforeRun=out.requests.length;
        out.w.document.querySelector('.apm-primary').click();
        await until(()=>out.completed||out.runError,'outside CSV TRAIN completion');
        if(out.runError)throw out.runError;
        assert.equal(out.params.siteSource.id,'csv');
        assert.equal(out.params.backgroundAllowed,null,'CSV background is not constrained to Romania');
        assert.equal(out.requests.filter(u=>u.includes('supabase')||u.includes('/rpc/')).length,0);
        assert.equal(out.requests.filter(u=>u.includes('imperium.ahlfeldt.se')).length,1,'the CSV replaces the catalogues, it does not re-query them');
        assert(out.requests.slice(beforeRun).every(u=>['image.discomap.eea.europa.eu','overpass-api.de'].includes(new URL(u).host)),'the run itself touches nothing but DEM and hydro');
        console.log('PASS outside Romania: DARE and ARIADNE queried and merged (one place attested by both appears once), no Romania database call, explicit CSV upload completes as before.');
    } finally {out.dom.window.close();}
    // The portal answers a small box with its density grid, not hits. ARIADNE must
    // still name itself in the panel, and each cell must arrive as one labelled point.
    const grid=harness('outsideGrid');
    try {
        await grid.pick(51,10);
        await until(()=>/outside Romania/.test(grid.w.document.querySelector('.apm-status').textContent),'grid load');
        const text=grid.w.document.querySelector('.apm-status').textContent;
        assert(/ARIADNE/.test(text),'ARIADNE is named next to DARE even when it answers with a grid: '+text);
        assert(/grid-cell point/.test(text),'and the cell points are named as cells: '+text);
        assert(/DARE 3 \+ ARIADNE [1-9]/.test(text),'both catalogues contribute: '+text);
        // The cell points must survive the TRAIN filter and reach the model.
        grid.w.document.querySelector('.apm-primary').click();
        await until(()=>grid.completed||grid.runError,'outside grid TRAIN completion');
        if(grid.runError)throw grid.runError;
        const cellPoints=(grid.params.records||[]).filter(r=>r.positionKind==='cell');
        assert(cellPoints.length>=1,'the grid cells reach the trainer as points: '+cellPoints.length);
        assert.equal(cellPoints[0].positionAccuracy,110,'with the cell accuracy, not an invented exact position');
        assert(grid.completed.diagnostics.sitesUsed>3,'and the model trains on DARE + cells: '+grid.completed.diagnostics.sitesUsed);
        console.log('PASS outside Romania grid: '+text.slice(0,180)+' → '+grid.completed.diagnostics.sitesUsed+' sites used');
    } finally {grid.dom.window.close();}

    const none=harness('outsideEmpty');
    try {
        await none.pick(51,10);
        await until(()=>/outside Romania/.test(none.w.document.querySelector('.apm-status').textContent),'empty ARIADNE load');
        const text=none.w.document.querySelector('.apm-status').textContent;
        assert(/ARIADNE 0/.test(text),'an ARIADNE that answers with nothing is named, not dropped: '+text);
        assert(/nothing usable/.test(text),'and says so in words: '+text);
        console.log('PASS outside Romania empty: '+text.slice(0,180));
    } finally {none.dom.window.close();}

    const many=harness('outsideMany');
    try {
        await many.pick(51,10);
        await until(()=>/outside Romania/.test(many.w.document.querySelector('.apm-status').textContent),'outside trade load');
        const status=many.w.document.querySelector('.apm-status').textContent;
        assert.match(status,/1[0-9] site/,'the merged catalogues exceed the minimum: '+status);
        assert(!many.w.document.querySelector('.apm-primary').disabled,'a runnable outside-Romania area can be trained');
        const beforeRun=many.requests.length;
        many.w.document.querySelector('.apm-primary').click();
        await until(()=>many.completed||many.runError,'outside trade TRAIN completion');
        if(many.runError)throw many.runError;
        assert.equal(many.params.siteSource.id,'dare+ariadne','the report names the catalogues that answered, not the Romanian repertory');
        assert.equal(many.params.backgroundAllowed,null,'backgrounds outside Romania are not restricted to Romanian territory');
        assert(many.completed.diagnostics.sitesUsed >= 10,'the outside sites actually reach the model: '+many.completed.diagnostics.sitesUsed);
        assert(many.completed.scoreStats.cells > 0,'the outside run really scored the terrain');
        const warns=many.completed.warnings||[];
        const outsideWarn=warns.find(w=>w.key==='warn.outsideBackground');
        assert(outsideWarn && /Background points are terrain samples/.test(outsideWarn.text),'the report states where the background came from');
        assert(warns.some(w=>w.key==='warn.exclusionUnknown'),'the missing Romanian UAT mask outside Romania is named, not silently ignored');
        assert(warns.some(w=>w.key==='warn.robustSkipped'),'too few sites for the robust fit is stated instead of quietly skipped');
        assert(many.requests.slice(beforeRun).every(u=>['image.discomap.eea.europa.eu','overpass-api.de'].includes(new URL(u).host)),'the run itself touches nothing but DEM and hydro');
        console.log('PASS outside Romania TRAIN: the builtin DARE/ARIADNE list trains against terrain backgrounds from the same box, with no Romanian-territory predicate.');
    } finally {many.dom.window.close();}
    let settlementResult=null, settlementExtent=null;
    // TRAIN puts the window on screen: blurred page, variable analysis, bar underneath.
    const screen=harness('ok',{canvas:true});
    try {
        await screen.pick(46.6,24.8);
        screen.w.document.querySelector('.apm-primary').click();
        const overlay=screen.w.document.querySelector('.apm-run-overlay');
        assert(overlay,'TRAIN shows a full-screen window while it runs');
        assert.equal(overlay.getAttribute('role'),'dialog');
        assert.equal(overlay.querySelector('.apm-run-title').textContent,'Building the TRAIN model…');
        const card=overlay.querySelector('.apm-run-card');
        const order=[].slice.call(card.children).map(n=>n.className);
        assert(order.indexOf('apm-run-visual')<order.indexOf('apm-run-bar')&&order.indexOf('apm-run-bar')<order.indexOf('apm-run-meta'),'the loading bar sits under the animation: '+order.join(','));
        assert.equal(overlay.querySelectorAll('.apm-run-ring').length,3,'the fallback animation is there');
        const widget=overlay.querySelector('.apm-run-live .apm-loading-preview');
        assert(widget,'the variable analysis is the animation, as before');
        assert.equal(overlay.querySelector('.apm-run-visual').hidden,true,'and the rings step aside for it');
        assert.equal(overlay.querySelector('.apm-run-card').classList.contains('is-live'),true);
        assert(widget.querySelector('.apm-preview-canvas'),'with the real canvas');
        assert(widget.querySelectorAll('.apm-preview-vars button').length===5,'and one row per variable');
        assert.equal(widget.querySelector('.apm-preview-head strong').textContent,'How each site is measured');
        assert(overlay.querySelector('.apm-run-cancel'),'the run can still be cancelled from the window');
        await until(()=>/Altitude: .* m/.test((overlay.querySelector('.apm-preview-values')||{}).textContent||''),'sample values in the window');
        const values=overlay.querySelector('.apm-preview-values').textContent;
        const site=overlay.querySelector('.apm-preview-site').textContent;
        assert(/\(.*\)/.test(values)||/water/.test(values),'the water distance names its class: '+values);
        assert(/·/.test(site),'and the site is named with its coordinates: '+site);
        assert(Number(overlay.querySelector('.apm-run-bar').getAttribute('aria-valuenow'))>0,'the bar is moving under it');
        await until(()=>screen.completed||screen.runError,'overlay TRAIN completion');
        if(screen.runError)throw screen.runError;
        // Remember what a settlement result covers and contains: the hoard run
        // must produce the same thing, not a smaller disc.
        settlementResult=screen.completed;
        const showMap=screen.w.document.querySelector('[data-preview-key="preview.showMap"]');
        if(showMap)showMap.click();
        assert.equal(screen.w.document.querySelector('.apm-run-overlay'),null,'the window is gone once the formula is dismissed');
        assert.equal(screen.w.document.querySelector('.apm-preview-host').parentNode.id,'apmNextPanel','the preview host returns to the panel');
        settlementExtent={lon:settlementResult.heatmap.dLon*settlementResult.heatmap.w,lat:settlementResult.heatmap.dLat*settlementResult.heatmap.h,
            cells:settlementResult.heatmap.sourceWidth*settlementResult.heatmap.sourceHeight};
        console.log('PASS run window: TRAIN shows the variable analysis for real sites in a window with the loading bar under it ('+site+' → '+values.slice(0,34)+'…)');
    } finally {screen.dom.window.close();}

    // No 2D canvas at all: the window must still work, with the rings.
    const noCanvas=harness('ok');
    try {
        await noCanvas.pick(46.6,24.8);
        noCanvas.w.document.querySelector('.apm-primary').click();
        const overlay=noCanvas.w.document.querySelector('.apm-run-overlay');
        assert(overlay,'the window still appears');
        assert.equal(overlay.querySelector('.apm-run-visual').hidden,false,'a widget that cannot start leaves the rings, not an empty card');
        assert(!overlay.querySelector('.apm-run-card').classList.contains('is-live'));
        await until(()=>noCanvas.completed||noCanvas.runError,'no-canvas TRAIN completion');
        if(noCanvas.runError)throw noCanvas.runError;
        assert.equal(noCanvas.w.document.querySelector('.apm-run-overlay'),null);
        console.log('PASS run window fallback: without a 2D canvas the rings stay and the run completes.');
    } finally {noCanvas.dom.window.close();}

    // The archaeological report asks this engine for its TRAIN baseline: same overlay.
    const reportRun=harness('ok');
    try {
        await reportRun.pick(46.6,24.8);
        const seen=[];
        const pending=reportRun.w.DetectLabApmUi.report.run({mode:'train',centre:{lat:46.6,lon:24.8},radiusKm:3,
            token:{cancelled:false},onProgress:function(key,pct){seen.push(key+':'+pct);}});
        const rep=reportRun.w.document.querySelector('.apm-run-overlay');
        assert(rep,'the report run gets the same on-screen animation');
        assert(/archaeological report is running the APM Next-Gen TRAIN model/.test(rep.querySelector('.apm-run-title').textContent),
            'and says whose run it is: '+rep.querySelector('.apm-run-title').textContent);
        const res=await pending;
        assert.equal(res.mode,'train','the report still receives the TRAIN result');
        assert.equal(reportRun.w.document.querySelector('.apm-run-overlay'),null,'and the overlay closes with the run');
        assert(seen.length>0,'the report keeps receiving progress: '+seen.slice(0,3).join(' '));
        assert.equal(reportRun.w.DetectLabApmRunOverlay.isOpen(),false);
        console.log('PASS report overlay: the archaeological report shows the same animation and bar while its Next-Gen TRAIN baseline runs.');
    } finally {reportRun.dom.window.close();}

    // The report's Next-Gen TRAIN baseline can also learn from hoards: the same
    // engine, the same window, only the dataset and its period list change.
    const reportHoards=harness('hoardsMany',{canvas:true});
    try {
        reportHoards.w.DetectLabHoardConfig.resolutionM=1000;reportHoards.w.DetectLabHoardConfig.trainingRadiusKm=20;
        await reportHoards.pick(46.75,25);
        const ui=reportHoards.w.DetectLabApmUi.report;
        const before=reportHoards.requests.length;
        const groups=await ui.periods({lat:46.75,lon:25},{cancelled:false},'hoards');
        assert(Array.isArray(groups),'the report can list hoard periods: '+JSON.stringify(groups));
        const asked=reportHoards.requests.slice(before);
        assert(asked.some(u=>u.includes('apm_hoards_within')),'from the hoard RPC only: '+asked.join(' '));
        assert(!asked.some(u=>u.includes('apm_sites_within')),'the settlement repertory is not touched');
        const pending=ui.run({mode:'train',category:'hoards',centre:{lat:46.75,lon:25},radiusKm:3,periodKey:'all',token:{cancelled:false}});
        const hoardOverlay=reportHoards.w.document.querySelector('.apm-run-overlay');
        assert(hoardOverlay,'the hoard baseline gets the run window too');
        await until(()=>hoardOverlay.querySelector('.apm-run-live .apm-loading-preview')||reportHoards.params,'hoard report preview');
        assert(hoardOverlay.querySelector('.apm-run-live .apm-loading-preview'),'and the variable analysis');
        const res=await pending;
        assert.equal(reportHoards.params.category,'hoards','the engine is told which category to train');
        assert.equal(res.mode,'train');
        assert.equal(res.category,'hoards','and the report gets the category back');
        assert(res.geojson&&res.thresholds,'with a usable baseline model behind it');
        assert.equal(reportHoards.w.document.querySelector('.apm-run-overlay'),null,'the window closes');
        console.log('PASS report hoards: the report\'s Next-Gen TRAIN baseline can be trained on hoards, from the hoard RPC, in the same window.');
    } finally {reportHoards.dom.window.close();}

    const hoard=harness();
    try {
        await hoard.pick(46.75,25);
        const before=hoard.requests.length;
        const selector=hoard.w.document.querySelector('.apm-category-picker');
        selector.value='hoards';selector.dispatchEvent(new hoard.w.Event('change'));
        await until(()=>hoard.w.document.querySelector('.apm-status').textContent.includes('Fewer than 10 usable hoards'),'hoard load');
        assert.deepEqual(hoard.requests.slice(before),['https://project.supabase.example/rest/v1/rpc/apm_hoards_within']);
        assert(!hoard.w.document.querySelector('input[type=file]').parentElement.hidden);
        assert(hoard.w.document.querySelector('.apm-primary').disabled);
        assert.equal(hoard.w.document.querySelector('.apm-period-picker').value,'all');
        assert(!hoard.ops.includes('sampleTile'),'fewer than 10 usable hoards never start a terrain request');
        console.log('PASS hoard UI: isolated hoard RPC only, <10 blocks and offers CSV, All periods default, the record count prevents terrain requests.');
    } finally {hoard.dom.window.close();}
    const hoardGate=harness('hoardsMany');
    try {
        hoardGate.w.DetectLabHoardConfig.release.operatorOverride=false; // the closed-gate state
        await hoardGate.pick(46.75,25);
        const selector=hoardGate.w.document.querySelector('.apm-category-picker');
        selector.value='hoards';selector.dispatchEvent(new hoardGate.w.Event('change'));
        await until(()=>/hoards with the selected deposit period|tezaurele cu perioada/.test(hoardGate.w.document.querySelector('.apm-status').textContent),'hoard-ready load');
        const hint=hoardGate.w.document.querySelector('.apm-period-hint').textContent;
        assert(/hoards/.test(hint) && !/settlements/.test(hint),'the period note speaks about hoards: '+hint);
        const loadBtn=[].slice.call(hoardGate.w.document.querySelectorAll('.apm-btn.apm-small')).filter(b=>/hoard/i.test(b.textContent))[0];
        assert(loadBtn,'the reload button names what it loads: '+[].slice.call(hoardGate.w.document.querySelectorAll('.apm-btn')).map(b=>b.textContent).join(' | '));
        assert(!/repertory|settlement/i.test(loadBtn.textContent),'and it no longer claims to reload Romanian repertory sites');
        const status=hoardGate.w.document.querySelector('.apm-status').textContent;
        assert(!/settlements|așezări/i.test(status),'the green status names hoards, not settlements: '+status);
        const run=hoardGate.w.document.querySelector('.apm-primary');
        assert(!run.disabled,'with enough hoards the button is clickable, so the gate can explain itself');
        assert(/not activated/i.test(run.title),'the button carries the pending-review reason: '+run.title);
        const before=hoardGate.ops.length;
        run.click();
        await until(()=>/not activated/i.test(hoardGate.w.document.querySelector('.apm-status').textContent),'hoard release gate message');
        assert(hoardGate.ops.slice(before).every(op=>op!=='sampleTile'),'the closed gate starts no terrain request');
        assert(!hoardGate.completed,'and produces no result');
        const i18n=hoardGate.w.DetectLabApmI18n;
        for(const key of ['hoard.periodApplied','hoard.periodHelp','hoard.choosePeriod']){
            assert(/tezaur/.test(i18n.t(key,'ro')),key+' is written for hoards in Romanian: '+i18n.t(key,'ro'));
            assert(!/așezăr|asezar/i.test(i18n.t(key,'ro')),key+' does not borrow settlement wording in Romanian');
            assert(!/settlement/i.test(i18n.t(key,'en')),key+' does not borrow settlement wording in English');
        }
        console.log('PASS hoard gate: the period note and status talk about hoards, the release gate answers a click with its reason instead of a dead button, and both languages name tezaure.');
    } finally {hoardGate.dom.window.close();}
    // Operator override: the switch is the operator's, not evidence. It must let
    // TRAIN run, name itself in the panel, and travel with the result.
    const ovr=harness('hoardsMany',{canvas:true});
    try {
        assert.equal(ovr.w.DetectLabHoardConfig.release.operatorOverride,true,'the operator switch ships ON at the operator request');
        ovr.w.DetectLabHoardConfig.resolutionM=1000;ovr.w.DetectLabHoardConfig.trainingRadiusKm=20; // synthetic window, same code path
        await ovr.pick(46.75,25);
        const selector=ovr.w.document.querySelector('.apm-category-picker');
        selector.value='hoards';selector.dispatchEvent(new ovr.w.Event('change'));
        await until(()=>/hoards with the selected deposit period/.test(ovr.w.document.querySelector('.apm-status').textContent),'override hoard load');
        const run=ovr.w.document.querySelector('.apm-primary');
        assert(!run.disabled,'operator override makes the button runnable');
        // The panel itself carries no override/licence/chronology essays any more;
        // the override is stated on the result the run produces.
        assert.equal(run.title,'','no override paragraph on the button: '+run.title);
        assert.equal(ovr.w.document.querySelector('.apm-hoard-override'),null,'no override note in the panel');
        const hoardText=ovr.w.document.querySelector('.apm-hoard-options').textContent;
        for(const essay of ['Training radius: 150 km','Hoard locations reflect','Sources: DARMC','Romanian periods inferred'])
            assert.equal(hoardText.includes(essay),false,'the panel no longer explains: '+essay);
        assert(ovr.w.document.querySelector('.apm-train .apm-note')&&[...ovr.w.document.querySelectorAll('.apm-train .apm-note')].filter(n=>/not activated/.test(n.textContent)).every(n=>n.hidden),'the closed-gate note is gone');
        run.click();
        const hOverlay=ovr.w.document.querySelector('.apm-run-overlay');
        assert(hOverlay,'a hoard run gets the same window');
        assert.equal(hOverlay.querySelector('.apm-run-title').textContent,'Building the hoard model…');
        assert(hOverlay.querySelector('.apm-run-live .apm-loading-preview'),'hoards get the variable analysis too: the sampling work is the same');
        await until(()=>ovr.completed||ovr.runError,'override hoard run: status='+ovr.w.document.querySelector('.apm-status').textContent);
        assert(!ovr.runError,'operator override trains hoards: '+(ovr.runError&&ovr.runError.message));
        assert.equal(ovr.params.category,'hoards');
        // Parity with settlements: same prediction window, same result structure.
        assert.equal(ovr.params.radiusKm,50,'the hoard run predicts over the same 50 km window as settlements');
        const hr=ovr.completed;
        for(const key of ['geojson','heatmap','thresholds','scoreStats','areaKm2','provenance','diagnostics']) assert(key in hr,'hoard result carries '+key+' like a settlement result');
        assert(hr.geojson.type==='FeatureCollection','the hoard output is a polygonised FeatureCollection too');
        assert(hr.heatmap.sourceWidth>10&&hr.heatmap.sourceHeight>10,'with a real heat raster: '+hr.heatmap.sourceWidth+'×'+hr.heatmap.sourceHeight);
        assert(hr.scoreStats.cells>0,'and scored cells: '+hr.scoreStats.cells);
        assert.deepEqual(Object.keys(hr.thresholds).sort(),Object.keys(settlementResult.thresholds).sort(),'same class thresholds');
        const hoardExtent={lon:hr.heatmap.dLon*hr.heatmap.w,lat:hr.heatmap.dLat*hr.heatmap.h};
        assert(Math.abs(hoardExtent.lon-settlementExtent.lon)/settlementExtent.lon<0.05&&Math.abs(hoardExtent.lat-settlementExtent.lat)/settlementExtent.lat<0.05,
            'the hoard result covers the same area as the settlement one ('+hoardExtent.lon.toFixed(3)+'° vs '+settlementExtent.lon.toFixed(3)+'°)');
        assert.equal(hr.diagnostics.category,'hoards');
        assert.equal(ovr.w.document.querySelector('.apm-note.apm-period-hint')!==null,true);
        const warns=(ovr.completed.warnings||[]).map(x=>x&&x.key);
        assert(warns.includes('warn.hoardOverride'),'the override travels with the result: '+warns.join(','));
        assert(/Operator override/.test(ovr.w.document.querySelector('.apm-warnings').textContent),'and it is listed in the result panel');
        console.log('PASS operator override: hoard TRAIN runs with the switch on; the panel stays clean and the override travels with the result.');
    } finally {ovr.dom.window.close();}
    const approx=harness('approximate');
    try {
        await approx.pick(46.75,25);
        const selector2=approx.w.document.querySelector('.apm-category-picker');
        selector2.value='hoards';selector2.dispatchEvent(new approx.w.Event('change'));
        await until(()=>/excluded/i.test(approx.w.document.querySelector('.apm-status').textContent),'approximate hoard load');
        const text=approx.w.document.querySelector('.apm-status').textContent;
        assert.match(text,/12 .*approximate/,'the panel names the approximate hoards it is hiding');
        assert.match(text,/include approximate/i,'and points at the switch that shows them');
        assert(approx.w.document.querySelector('.apm-primary').disabled,'training still blocked at 3 usable');
        console.log('PASS hoard approximate hint: a zero caused by the position filter is named, with the count and the switch, instead of a bare 0.');
    } finally {approx.dom.window.close();}
    const race=harness();
    try {
        await race.pick(46.75,25);
        const jobs=[];
        race.w.DetectLabApmPipeline.runTrain=(session,params)=>new Promise((resolve,reject)=>jobs.push({resolve,reject,params}));
        const run=race.w.document.querySelector('.apm-primary');
        run.click();assert.equal(jobs.length,1);
        race.clickText('Cancel');assert.equal(jobs[0].params.token.cancelled,true);
        run.click();assert.equal(jobs.length,2);
        jobs[1].params.onProgress('prog.train',65);
        const progress=race.w.document.querySelector('.apm-status').textContent;
        jobs[0].params.onProgress('prog.done',100);
        jobs[0].reject(Error('late error from cancelled run'));
        await delay(10);
        assert.equal(race.w.document.querySelector('.apm-status').textContent,progress,'stale error/progress cannot replace new status');
        assert(run.disabled,'stale cleanup cannot release the new busy gate');
        assert(race.w.document.querySelector('.apm-period-picker').disabled,'new period chooser stays locked while running');
        race.clickText('Cancel');assert.equal(jobs[1].params.token.cancelled,true,'new cancellation token survived old cleanup');
        jobs[1].resolve({});await delay(10);
        assert(!run.disabled);
        console.log('PASS cancel/restart race: old progress, errors and cleanup cannot overwrite the new run or its cancellation token.');
    } finally {race.dom.window.close();}
    const fail=harness('error');
    try {
        await fail.pick(46.75,25);
        assert.equal(fail.requests.length,1);
        assert.match(fail.w.document.querySelector('.apm-status').textContent,/failed.*not authorised.*CSV/);
        assert(!fail.w.document.querySelector('input[type=file]').parentElement.hidden);
        assert(fail.w.document.querySelector('.apm-primary').disabled);
        console.log('PASS RPC failure: explicit error + CSV upload, no fallback request.');
    } finally {fail.dom.window.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
