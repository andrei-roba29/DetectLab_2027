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
    else data = {query:{pages:{1:{extract:'A building that was built as a church. Additional text.'}}}};
    return Promise.resolve({ok:true,json:() => Promise.resolve(data)});
};
const events = {}, docEvents = {};
const leaflet = {on:(name,cb) => events[name] = cb,closePopup(p){p.remove();},
    getContainer:() => ({addEventListener:(name,cb) => events[name] = cb})};
const root = {_currentLang:() => 'en',L:{popup(options) {
    const p = {options,opened:false,on(name,cb){this['on'+name]=cb;return this;},
        setLatLng(v){this.latlng=v;return this;},setContent(html){this.html=html;return this;},
        openOn(){this.opened=true;return this;},remove(){this.opened=false;if(this.onremove)this.onremove();}};
    root.lastPopup=p;return p;
}}};
const sandbox = {window:root,document:{addEventListener:(name,cb) => docEvents[name]=cb},
    fetch:fetchMock,Map,Set,URL,AbortController,Intl,console};
vm.runInNewContext(fs.readFileSync('js/heritage-popup.js','utf8'), sandbox);
const popupModule = root.DetectLabHeritagePopups, t = popupModule._test;
const position = {lat:46.7,lng:23.6};
const ctx = {iso:'RO',name:'Romania'};
const wd = {qid:'Q18538001',label:'Archdiocesan church of Feleacu',label_local:'Biserica ortodoxă din Feleacu',
    cls:'Q16970,Q44539',img:'RO CJ Feleacu 1.jpg',des:'Historic Monument'};
const osm = {id:'way/879915023',name:'Mănăstirea Feleacu',other:'religion=christian;building=church',
    damage_event:'fire',status:'damaged',gone:1};
const inventory = {rid:'sample',iso3:'ROU',name:'[[Biserica veche|Biserica „Cuvioasa Paraschiva”]]',
    source:'rou-institutul-national-al-patrimoniului',kind:'monuments',designation:'Historic Monument',
    licence_class:'open',url:'https://example.org/record',wikidata:'Q18538001'};
assert.equal(t.wikitext('[[A|B]] and [[C]]'),'B and C');
assert.equal(t.safeUrl('javascript:alert(1)'),'');
assert.deepEqual(JSON.parse(JSON.stringify(t.parseOther('religion=christian;building=church'))),{religion:'christian',building:'church'});
assert.deepEqual(JSON.parse(JSON.stringify(t.parseOther('{"religion":"christian"}'))),{religion:'christian'});
assert(!t.wikidataHTML(wd,ctx,position,{}).includes('terria-catalog.prod.'));
assert(t.wikidataHTML(wd,ctx,position,{}).includes('Special:FilePath/RO%20CJ%20Feleacu%201.jpg?width=400'));
assert(t.wikidataHTML({qid:'Q1',label:'No photo'},ctx,position,{}).indexOf('heritage-popup-photo') < 0);
assert(t.inventoriesHTML(inventory,ctx).includes('Biserica „Cuvioasa Paraschiva”'));
assert(!t.inventoriesHTML(inventory,ctx).includes('[['));
assert(t.inventoriesHTML(inventory,ctx).includes('Open record ↗'));
assert(!t.inventoriesHTML({name:'[[A|B]]',url:'javascript:alert(1)'},ctx).includes('href="javascript:'));
assert(t.wikidataHTML({qid:'Q1',label:'<script>alert(1)</script>'},ctx,position,{}).includes('&lt;script&gt;'));
assert(t.osmHTML({id:'way/1',name:'No optional tags'},'osm',{descriptions:{}}).includes('No optional tags'));
assert(t.osmHTML(osm,'damage',{descriptions:{}}).includes('https://www.openstreetmap.org/way/879915023'));
assert(t.osmHTML(osm,'damage',{descriptions:{}}).includes('Destroyed'));
assert(t.osmHTML(osm,'osm',{descriptions:{}}).includes('Tag:religion=christian'));
const feature = (id,properties,coordinates) => ({layer:{id:'heritage-'+id},properties,geometry:{type:'Point',coordinates}});
let rendered = [];
const map = {getLayer:() => true, project:() => ({x:20,y:20}),queryRenderedFeatures:() => rendered};
const active = {wikidata:true,osm:true,damage:true,inventories:true};
popupModule.attach(map,leaflet,[{id:'wikidata'},{id:'osm'},{id:'damage'},{id:'inventories'}],active,
    () => ctx, id => id);
const tick = () => new Promise(r => setTimeout(r,10));
(async () => {
    rendered = [feature('wikidata',wd,[23.61,46.72])];
    events.mousemove({latlng:position});
    assert(root.lastPopup.opened);
    assert.equal(root.lastPopup.options.closeButton,true);
    assert.equal(root.lastPopup.options.anchor,'bottom');
    await tick();
    assert(root.lastPopup.html.includes('church building'));
    assert(root.lastPopup.html.includes('Biserica ortodoxă din Feleacu'));
    assert(root.lastPopup.html.includes('Romania'));
    assert(root.lastPopup.html.includes('lat=46.72&amp;lng=23.61'));
    assert(root.lastPopup.html.includes('ro.wikipedia.org/wiki/Biserica_din_Feleacu'));
    const firstCount = requests.filter(x => x.url.includes('wbgetentities')).length;
    events.mousemove({latlng:position});
    events.click({latlng:position});
    assert.equal(requests.filter(x => x.url.includes('wbgetentities')).length,firstCount);
    rendered = [];
    events.mousemove({latlng:position});
    assert(root.lastPopup.opened,'pinned popup survives mouseleave over empty space');
    docEvents.keydown({key:'Escape'});
    assert(!root.lastPopup.opened);
    rendered = [feature('osm',osm,[23.6,46.7])];
    events.mousemove({latlng:position});
    await tick();
    assert(root.lastPopup.html.includes('A building that was built as a church.'));
    const wikiCount = requests.filter(x => x.url.includes('wiki.openstreetmap.org/w/api.php')).length;
    events.mousemove({latlng:position});
    assert.equal(requests.filter(x => x.url.includes('wiki.openstreetmap.org/w/api.php')).length,wikiCount);
    rendered = [];
    events.mousemove({latlng:position});
    assert(!root.lastPopup.opened,'hover popup closes over empty map');
    rendered = [feature('osm',{id:'way/111',name:'Pending',historic:'unknown'},[23.6,46.7])];
    events.mousemove({latlng:position});
    rendered = [];
    events.mousemove({latlng:position});
    assert.equal(aborted,1,'unfinished description request is aborted on feature leave');
    rendered = [feature('inventories',inventory,[24,45])];
    events.click({latlng:position});
    assert(root.lastPopup.html.includes('Biserica „Cuvioasa Paraschiva”'));
    assert(root.lastPopup.html.includes('licence:'));
    rendered = [];
    events.click({latlng:position});
    assert(!root.lastPopup.opened,'map click closes pin');
    assert.equal(requests.filter(x => x.url.endsWith('wikidata-all-classes.json')).length,1);
    console.log('Rich Heritage popup rendering, hover/pin/ESC, caching and real field fixtures: OK');
})().catch(e => {console.error(e);process.exitCode=1;});
