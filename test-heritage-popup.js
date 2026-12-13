#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const requests = [];
let aborted = 0;
const classes = [{q:'Q16970',label:'church building',n:10},{q:'Q44539',label:'temple',n:2}];
const fetchMock = (url, options = {}) => {
    requests.push({url, signal:options.signal});
    if (url.includes('Tag%3Ahistoric%3Dunknown')) return new Promise((resolve,reject) => {
        options.signal.addEventListener('abort', () => { aborted++; reject(new Error('aborted')); });
    });
    let data;
    if (url.endsWith('wikidata-all-classes.json')) data = classes;
    else if (url.includes('wbgetentities')) data = {entities:{Q18538001:{sitelinks:{rowiki:{site:'rowiki',title:'Biserica din Feleacu'}}}}};
    else data = {query:{pages:{1:{extract:url.includes('religion%3Dchristian')
        ? 'Classify a religious feature (e.g. church) as Christian. Additional text.'
        : 'A building that was built as a church. Additional text.'}}}};
    return Promise.resolve({ok:true,json:() => Promise.resolve(data)});
};
const events = {}, docEvents = {};
const container = {addEventListener:(name,cb) => events[name] = cb};
const panes = {}, position = {x:13,y:-27};
const leaflet = {on:(names,cb) => names.split(/\s+/).forEach(name => events[name] = cb),closePopup(p){p.remove();},
    getContainer:() => container, _getMapPanePos:() => position,
    getPane:(name) => panes[name],
    createPane:(name,parent) => { const pane = {style:{},parent}; panes[name]=pane; return pane; }};
const root = {_currentLang:() => 'en',L:{DomUtil:{setPosition(pane,pos) { pane.position={x:pos.x,y:pos.y}; }},popup(options) {
    const p = {options,opened:false,on(name,cb){this['on'+name]=cb;return this;},
        setLatLng(v){this.latlng=v;return this;},setContent(html){this.html=html;return this;},
        openOn(){this.opened=true;return this;},remove(){this.opened=false;if(this.onremove)this.onremove();}};
    root.lastPopup=p;return p;
}}};
const sandbox = {window:root,document:{addEventListener:(name,cb) => docEvents[name]=cb},
    fetch:fetchMock,Map,Set,URL,AbortController,Intl,console};
vm.runInNewContext(fs.readFileSync('js/heritage-popup.js','utf8'), sandbox);
const popupModule = root.DetectLabHeritagePopups, t = popupModule._test;
const positionLatLng = {lat:46.7,lng:23.6};
const ctx = {iso:'RO',name:'Romania'};
const wd = {qid:'Q18538001',label:'Archdiocesan church of Feleacu',label_local:'Biserica ortodoxă din Feleacu',
    cls:'Q16970,Q44539',img:'RO CJ Feleacu 1.jpg',des:'Historic Monument'};
const osm = {id:'way/879915023',name:'Mănăstirea Feleacu',other:'religion=christian;building=church',
    damage_event:'fire',status:'damaged',gone:1};
const church = {id:'way/942794206',name:'Biserica Sfinții Arhangheli Mihail și Gavril',
    worship:'christian',other:'[++status=was++];building=church;highway=give_way;denomination=orthodox',
    status:'was',gone:1,height:10,levels:2};
const unnamed = {id:'node/3814255134',status:'was',gone:1,highway:'give_way',other:'[++status=was++]'};
const inventory = {rid:'sample',iso3:'ROU',name:'[[Biserica veche|Biserica „Cuvioasa Paraschiva”]]',
    source:'rou-institutul-national-al-patrimoniului',kind:'monuments',designation:'Historic Monument',
    licence_class:'open',url:'https://example.org/record',wikidata:'Q18538001'};
assert.equal(t.wikitext('[[A|B]] and [[C]]'),'B and C');
assert.equal(t.safeUrl('javascript:alert(1)'),'');
assert.deepEqual(JSON.parse(JSON.stringify(t.parseOther('religion=christian;building=church'))),{religion:'christian',building:'church'});
assert.deepEqual(JSON.parse(JSON.stringify(t.parseOther('{"religion":"christian"}'))),{religion:'christian'});
assert(!t.wikidataHTML(wd,ctx,positionLatLng,{}).includes('terria-catalog.prod.'));
assert(t.wikidataHTML(wd,ctx,positionLatLng,{}).includes('Special:FilePath/RO%20CJ%20Feleacu%201.jpg?width=400'));
assert(fs.readFileSync('css/heritage-popup.css','utf8').includes('aspect-ratio: 4 / 3'));
assert(t.wikidataHTML({qid:'Q1',label:'No photo'},ctx,positionLatLng,{}).indexOf('heritage-popup-photo') < 0);
assert(t.inventoriesHTML(inventory,ctx).includes('Biserica „Cuvioasa Paraschiva”'));
assert(!t.inventoriesHTML(inventory,ctx).includes('[['));
assert(t.inventoriesHTML(inventory,ctx).includes('Open record ↗'));
assert(!t.inventoriesHTML({name:'[[A|B]]',url:'javascript:alert(1)'},ctx).includes('href="javascript:'));
assert(t.wikidataHTML({qid:'Q1',label:'<script>alert(1)</script>'},ctx,positionLatLng,{}).includes('&lt;script&gt;'));
assert(t.osmHTML({id:'way/1',name:'No optional tags'},'osm',{descriptions:{}}).includes('No optional tags'));
assert(t.osmHTML(osm,'damage',{descriptions:{}}).includes('https://www.openstreetmap.org/way/879915023'));
assert(t.osmHTML(osm,'damage',{descriptions:{}}).includes('Destroyed'));
assert(t.osmHTML(osm,'osm',{descriptions:{}}).includes('Tag:religion=christian'));
const churchHTML = t.osmHTML(church,'osm',{position:positionLatLng,zoom:13.256,
    descriptions:{'worship=christian':'Classify a religious feature (e.g. church) as Christian.'}});
assert(churchHTML.includes('Biserica Sfinții Arhangheli Mihail și Gavril'));
assert(churchHTML.includes('Tag:worship=christian'));
assert(churchHTML.includes('Tag:building=church'));
assert(churchHTML.includes('>christian</a>'));
assert(churchHTML.includes('>church</a>'));
assert(churchHTML.includes('Classify a religious feature'));
assert(churchHTML.includes('zoom=13.26'));
assert(churchHTML.includes('appMode=terrain&amp;viewMode=3d'));
assert(churchHTML.includes('https://www.openstreetmap.org/way/942794206'));
for (const noise of ['++','osm worship','osm religion','osm building','osm status','osm gone','osm highway','osm height','osm levels','osm parts'])
    assert(!churchHTML.includes(noise),'internal tag leaked: ' + noise);
const desired = t.osmHTML({id:'way/689067557',name:'Biserica Sfânta Treime',
    worship:'christian',building:'church'},'osm',{position:positionLatLng,zoom:13,descriptions:{}});
assert(desired.includes('<strong>Biserica Sfânta Treime</strong>'));
assert(desired.includes('Tag:worship=christian'));
assert(desired.includes('Tag:building=church'));
assert(desired.includes('https://www.openstreetmap.org/way/689067557'));
assert(!desired.includes('worship=christian</a>'));
assert(!desired.includes('building=church</a>'));
assert(!desired.includes('osm worship'));
assert(!desired.includes('osm building'));
const minimal = t.osmHTML(unnamed,'osm',{position:positionLatLng,zoom:13,descriptions:{}});
assert(!minimal.includes('<strong>node/3814255134</strong>'));
assert(!minimal.includes('heritage-popup-tags'));
assert(minimal.includes('open on OpenStreetMap'));
assert(minimal.includes('historical imagery'));
const damageHTML = t.osmHTML(Object.assign({},unnamed,{damage_date:'20240510',damage_type:'fire'}),'damage',
    {position:positionLatLng,zoom:13,descriptions:{}});
assert(damageHTML.includes('damage date:</b> 2024-05-10'));
assert(damageHTML.includes('damage type:</b> fire'));
assert(!damageHTML.includes('osm status'));
assert(!damageHTML.includes('++'));
const feature = (id,properties,coordinates) => ({layer:{id:'heritage-'+id},properties,geometry:{type:'Point',coordinates}});
let rendered = [];
const map = {getLayer:() => true, getZoom:() => 13.256,
    project:() => ({x:20,y:20}),queryRenderedFeatures:() => rendered};
const active = {wikidata:true,osm:true,damage:true,inventories:true};
popupModule.attach(map,leaflet,[{id:'wikidata'},{id:'osm'},{id:'damage'},{id:'inventories'}],active,
    () => ctx, id => id);
const popupPane = panes.heritageFeaturePopupPane;
assert.equal(popupPane.parent,container,'popup pane must be a sibling of the MapLibre overlay');
assert(Number(popupPane.style.zIndex) > 410,'popup pane must paint over the points');
assert.deepEqual(popupPane.position,{x:13,y:-27});
position.x=24; events.move();
assert.deepEqual(popupPane.position,{x:24,y:-27},'popup pane must follow Leaflet pan');
position.y=-41; events.zoomanim();
assert.deepEqual(popupPane.position,{x:24,y:-41},'popup pane must follow zoom animations');
const tick = () => new Promise(r => setTimeout(r,10));
(async () => {
    rendered = [feature('wikidata',wd,[23.61,46.72])];
    events.mousemove({latlng:positionLatLng});
    assert(root.lastPopup.opened);
    assert.equal(root.lastPopup.options.closeButton,true);
    assert.equal(root.lastPopup.options.anchor,'bottom');
    assert.equal(root.lastPopup.options.pane,'heritageFeaturePopupPane');
    await tick();
    assert(root.lastPopup.html.includes('church building'));
    assert(root.lastPopup.html.includes('Biserica ortodoxă din Feleacu'));
    assert(root.lastPopup.html.includes('Romania'));
    assert(root.lastPopup.html.includes('lat=46.72&amp;lng=23.61'));
    assert(root.lastPopup.html.includes('ro.wikipedia.org/wiki/Biserica_din_Feleacu'));
    const firstCount = requests.filter(x => x.url.includes('wbgetentities')).length;
    events.mousemove({latlng:positionLatLng});
    events.click({latlng:positionLatLng});
    assert.equal(requests.filter(x => x.url.includes('wbgetentities')).length,firstCount);
    rendered = [];
    events.mousemove({latlng:positionLatLng});
    assert(root.lastPopup.opened,'pinned popup survives mouseleave over empty space');
    docEvents.keydown({key:'Escape'});
    assert(!root.lastPopup.opened);
    rendered = [feature('osm',osm,[23.6,46.7])];
    events.mousemove({latlng:positionLatLng});
    await tick();
    assert(root.lastPopup.html.includes('Classify a religious feature (e.g. church) as Christian.'));
    assert(root.lastPopup.html.includes('zoom=13.26'));
    const wikiCount = requests.filter(x => x.url.includes('wiki.openstreetmap.org/w/api.php')).length;
    events.mousemove({latlng:positionLatLng});
    assert.equal(requests.filter(x => x.url.includes('wiki.openstreetmap.org/w/api.php')).length,wikiCount);
    rendered = [];
    events.mousemove({latlng:positionLatLng});
    assert(!root.lastPopup.opened,'hover popup closes over empty map');
    rendered = [feature('osm',{id:'way/111',name:'Pending',historic:'unknown'},[23.6,46.7])];
    events.mousemove({latlng:positionLatLng});
    rendered = [];
    events.mousemove({latlng:positionLatLng});
    assert.equal(aborted,1,'unfinished description request is aborted on feature leave');
    rendered = [feature('inventories',inventory,[24,45])];
    events.click({latlng:positionLatLng});
    assert(root.lastPopup.html.includes('Biserica „Cuvioasa Paraschiva”'));
    assert(root.lastPopup.html.includes('licence:'));
    rendered = [];
    events.click({latlng:positionLatLng});
    assert(!root.lastPopup.opened,'map click closes pin');
    assert.equal(requests.filter(x => x.url.endsWith('wikidata-all-classes.json')).length,1);
    // A low-zoom tile can arrive before its async cluster GeoJSON is drawn.
    // The original vector point remains visible: hover and click must not
    // silently query only the empty cluster-single layer in that interval.
    let lowZoom = 8, clustered = false, grouped = false;
    leaflet.getZoom = () => lowZoom;
    map.queryRenderedFeatures = (_pixel,options) => {
        if (grouped) return [];
        if (options.layers.includes('heritage-wikidata-cluster-single') && clustered)
            return [{layer:{id:'heritage-wikidata-cluster-single'},properties:wd,
                geometry:{type:'Point',coordinates:[23.61,46.72]}}];
        if (options.layers.includes('heritage-wikidata') && !clustered)
            return [feature('wikidata',wd,[23.61,46.72])];
        return [];
    };
    popupModule.attach(map,leaflet,[{id:'wikidata'}],{wikidata:true},() => ctx,id => id,
        {showing:() => clustered});
    events.mousemove({latlng:positionLatLng});
    assert(root.lastPopup.opened,'hover works while the cluster source is not ready');
    events.click({latlng:positionLatLng});
    assert(root.lastPopup.opened,'click pins the visible original point');
    docEvents.keydown({key:'Escape'});
    clustered = true;
    events.mousemove({latlng:positionLatLng});
    assert(root.lastPopup.opened,'individual low-zoom cluster point opens its popup');
    docEvents.keydown({key:'Escape'});
    grouped = true;
    events.mousemove({latlng:positionLatLng});
    assert(!root.lastPopup.opened,'a cluster bubble is not a made-up individual record');
    grouped = false; clustered = false; lowZoom = 11;
    events.mousemove({latlng:positionLatLng});
    assert(root.lastPopup.opened,'original point remains pickable at detailed zoom');
    docEvents.keydown({key:'Escape'});
    const leafletCss = fs.readFileSync('css/leaflet.css','utf8');
    const popupCss = fs.readFileSync('css/heritage-popup.css','utf8');
    assert(/\.leaflet-fade-anim \.leaflet-popup\s*\{\s*opacity:\s*0/.test(leafletCss),
        'Leaflet defaults popups outside map-pane to transparent');
    assert(/\.leaflet-fade-anim \.leaflet-pane \.heritage-feature-popup\s*\{\s*opacity:\s*1/.test(popupCss),
        'Heritage viewport-level pane must explicitly render visible popups');

    console.log('Rich Heritage popup rendering, hover/pin/ESC, caching and real field fixtures: OK');
})().catch(e => {console.error(e);process.exitCode=1;});
