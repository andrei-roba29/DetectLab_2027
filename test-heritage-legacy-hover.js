const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const root = {};
vm.runInNewContext(fs.readFileSync('js/heritage-legacy-hover.js','utf8'),{window:root,WeakMap,setTimeout,clearTimeout});
function emitter() { const events={}; return {on(type,fn) {(events[type] ||= []).push(fn);},fire(type,arg) { (events[type] || []).forEach(fn=>fn(arg)); }}; }
const map=emitter();
function layer() {
    const item=emitter(); const element={addEventListener(type,fn) { this[type]=fn; }};
    item.popup={getElement:()=>element}; item.opened=0; item.closed=0;
    item.getPopup=()=>item.popup;
    item.openPopup=()=>{item.opened++;}; item.closePopup=()=>{item.closed++; map.fire('popupclose',{popup:item.popup});};
    return item;
}
(async () => {
    const first=layer(), second=layer();
    root.DetectLabLegacyHeritageHover.wire(first,map);
    root.DetectLabLegacyHeritageHover.wire(second,map);
    root.DetectLabLegacyHeritageHover.wire(first,map); // no duplicate listeners
    first.fire('mouseover'); assert.equal(first.opened,1);
    first.fire('mouseout'); first.popup.getElement().mouseenter();
    await new Promise(r=>setTimeout(r,210)); assert.equal(first.closed,0,'popup can be entered from point');
    first.fire('click'); first.fire('mouseout');
    await new Promise(r=>setTimeout(r,210)); assert.equal(first.closed,0,'click pins hover preview');
    second.fire('mouseover'); assert.equal(second.opened,0,'pinned feature is not replaced');
    map.fire('popupclose',{popup:first.popup});
    second.fire('mouseover'); assert.equal(second.opened,1);
    second.fire('mouseout'); await new Promise(r=>setTimeout(r,210));
    assert.equal(second.closed,1,'unpinned preview closes on leave');
    second.fire('mouseover'); second.fire('remove');
    assert.equal(second.closed,2,'switching off removes popup');
    const app=fs.readFileSync('js/map-app.js','utf8');
    assert(app.includes("map.on('mousemove', function (e) {") && app.includes('_showArchPreview(record.layerId,record.properties,record.latlng,false)'));
    console.log('Legacy Heritage hover, pin, leave, removal and archaeological canvas wiring: OK');
})().catch(e=>{console.error(e);process.exitCode=1;});
