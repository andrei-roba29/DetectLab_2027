/* Albania section chevrons use the same SVG geometry and header control as
 * the new shared Heritage accordion, with working click/keyboard semantics. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const src = fs.readFileSync('js/asig-albania-layers.js', 'utf8');
const css = fs.readFileSync('css/styles.css', 'utf8');
const heritage = fs.readFileSync('index.html', 'utf8');
const sectionCode = src.slice(src.indexOf('    function sectionNode(sectionId)'),
    src.indexOf('    /* Master switch of one section',src.indexOf('    function sectionNode(sectionId)')));
const toggleCode = src.slice(src.indexOf('    function toggleSection(sectionId)'),
    src.indexOf('    /* Diacritics-insensitive',src.indexOf('    function toggleSection(sectionId)')));
function element(tag) {
    return {tag,style:{},attributes:{},children:[],listeners:{},
        setAttribute(k,v){this.attributes[k]=String(v);if(k==='id')this.id=String(v);},
        getAttribute(k){return this.attributes[k];},
        appendChild(child){this.children.push(child);},
        addEventListener(k,fn){this.listeners[k]=fn;}};
}
const document={createElementNS(namespace,tag){assert.equal(namespace,'http://www.w3.org/2000/svg');return element(tag);}};
function el(tag,attrs,children) {
    const node=element(tag);
    for(const [key,value] of Object.entries(attrs||{})) {
        if(key==='className')node.className=value;
        else if(key==='text')node.textContent=value;
        else node.setAttribute(key,value);
    }
    (children||[]).forEach(child=>node.appendChild(child));
    return node;
}
const runtime={collapsed:{},sectionNodes:{}};
const LAYERS=[{section:'maps',id:'a'},{section:'maps',id:'b'}];
let saves=0;
const ctx={document,el,runtime,LAYERS,CONFIG:{sections:[{id:'maps',title:'Maps'}]},
    sectionById:id=>({id,title:'Maps'}),text:x=>x,words:()=>({expand:'Expand section',toggle:'On / off'}),
    createRow:def=>element(def.id),syncSectionMaster:()=>{},save:()=>{saves++;}};
vm.runInNewContext(sectionCode+toggleCode,ctx);
const row=ctx.sectionNode('maps'),node=runtime.sectionNodes.maps;
assert.equal(row.className,'albania-section transp-layer-row');
assert.equal(node.button.className,'albania-section-expand');
assert.equal(node.button.attributes['aria-expanded'],'true');
assert.equal(node.button.attributes['aria-label'],'Maps — Expand section');
assert.equal(node.icon.tag,'svg');
assert.equal(node.icon.attributes['viewBox'],'0 0 12 12');
assert.equal(node.icon.attributes['aria-hidden'],'true');
assert.equal(node.icon.attributes.focusable,'false');
assert.equal(node.icon.children[0].tag,'polyline');
for(const key of ['points','stroke','stroke-width','stroke-linecap','stroke-linejoin']) {
    const expected={points:'2,4 6,8 10,4',stroke:'currentColor','stroke-width':'1.8',
        'stroke-linecap':'round','stroke-linejoin':'round'}[key];
    assert.equal(node.icon.children[0].attributes[key],expected);
    assert(heritage.includes(key+'="'+expected+'"'),'same SVG stroke as shared Heritage header');
}
assert.equal(node.body.children.length,2);
let prevented=false,stopped=false;
node.button.listeners.click({preventDefault(){prevented=true;},stopPropagation(){stopped=true;}});
assert(prevented&&stopped);
assert.equal(node.button.attributes['aria-expanded'],'false');
assert.equal(node.head.attributes['aria-expanded'],'false');
assert.equal(node.body.style.display,'none');
assert.equal(node.icon.style.transform,'rotate(-90deg)');
node.button.listeners.click({preventDefault(){},stopPropagation(){}});
assert.equal(node.button.attributes['aria-expanded'],'true');
assert.equal(node.body.style.display,'');
assert.equal(node.icon.style.transform,'');
assert.equal(saves,2);
assert(css.includes('.albania-section-expand:focus-visible'));
assert(css.includes('.albania-section-expand svg { transition: transform 0.25s ease; }'));
assert(css.includes('@media (prefers-reduced-motion: reduce)'));
assert(!src.includes("text: '▾'"),'old text caret is gone');
console.log('Albania: Heritage-matched SVG chevron, collapse and accessibility: OK');
