/* Audit Romanian-visible names in country-owned dynamic panel catalogues. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const locale = require('./js/country-layer-ro.js');
const configs = {
    AL:require('./js/asig-albania-layers.config.js'),
    DK:require('./js/danish-layers.config.js'),
    FI:require('./js/finland-layers.config.js')
};
let audited=0;
for (const [country,config] of Object.entries(configs)) {
    for (const layer of config.layers) {
        assert(layer.title?.en && layer.title?.ro, country+' '+layer.id+' missing title');
        const expected=locale.title(country,layer.id,layer.title.en);
        assert(expected, country+' '+layer.id+' missing curated Romanian title');
        assert.equal(layer.title.ro,expected,country+' '+layer.id+' not localized in config');
        if (!/^\d{4}$/.test(layer.title.en) && layer.title.en!=='LiDAR')
            assert.notEqual(layer.title.ro,layer.title.en,country+' '+layer.id+' remains English');
        audited++;
    }
    for(const group of config.sections||config.panelGroups||config.groups||[]) {
        const pair=group.label || group.title;
        if (locale.groups[country][group.id]) {
            assert.equal(pair.ro,locale.groups[country][group.id],country+' '+group.id+' group label');
        }
    }
}
assert.equal(configs.AL.byId('ortho_2018').title.ro,'Ortofotoplan 2018');
const sourceCatalogue=require('./data/asig-layers.data.js');
const asigOriginal=sourceCatalogue.sections.flatMap(section=>section.layers).find(layer=>layer.id==='cadastral_zone');
assert.equal(configs.AL.byId('cadastral_zone').title.en,asigOriginal.title);
assert.equal(configs.AL.byId('cadastral_zone').name,asigOriginal.name || '',
    'upstream ASIG WMS name is untouched by the translated display title');
for (const moduleName of ['asig-albania-layers','danish-layers','finland-layers']) {
    assert(fs.readFileSync('js/'+moduleName+'.js','utf8').includes('detectlab:langchange'),
        moduleName+' must refresh its rows when the UI language changes');
}
assert.equal(configs.DK.title(configs.DK.byId('fortidsminder'),'ro'),
    'Danemarca · monumente antice protejate (suprafețe)');
assert.equal(configs.DK.title(configs.DK.byId('fortidsminder'),'da'),configs.DK.byId('fortidsminder').title.da);
assert.equal(configs.FI.byId('mj-kiinteat-pisteet').title.ro,'Vestigii arheologice imobile · puncte');
assert(configs.FI.SUBGROUP_LABELS.kiiteat.ro && configs.FI.REGISTER_CATEGORIES[0].label.ro);
const html=fs.readFileSync('index.html','utf8');
const sw=fs.readFileSync('sw.js','utf8');
// The ordinary country-scoped rows are static translation keys in index.html;
// audit their Romanian dictionary alongside the dynamic AL/DK/FI catalogues.
const vm=require('node:vm');
const translationSource=fs.readFileSync('js/translations.js','utf8');
const dictionaries=vm.runInNewContext(translationSource.slice(0,
    translationSource.indexOf('const LANGUAGE_STORAGE_KEY'))+'\ntranslations');
const staticKeys=[...html.matchAll(/data-key="(layer_[^"]+)"/g)].map(match=>match[1]);
for (const key of new Set(staticKeys)) {
    for (const [lang,dict] of Object.entries(dictionaries)) {
        assert(dict[key],key+' missing '+lang+' static panel label');
    }
}
const hoards=fs.readFileSync('js/hoards-layers.js','utf8');
assert(hoards.includes("ro: 'Tezaure monetare carolingiene'"));
assert(hoards.includes("ro: 'Tezaure monetare galice'"));
const asset='js/country-layer-ro.js?v=20261213-ro-country-titles';
assert(html.includes(asset) && sw.includes(asset));
// The Danish config is re-tagged whenever its catalogue changes, so compare
// against the live URL: what matters here is only that the Romanian labels are
// loaded BEFORE the config they patch.
const danishConfig=(html.match(/src="(js\/danish-layers\.config\.js\?v=[^"]+)"/)||[])[1];
assert(danishConfig,'index.html loads the Danish config with a cache-busting tag');
assert(html.indexOf(asset)<html.indexOf(danishConfig));
assert(html.indexOf(asset)<html.indexOf('js/finland-layers.config.js?v=20261213-ro-country-titles'));
assert(html.indexOf(asset)<html.indexOf('js/asig-albania-layers.config.js?v=20261213-ro-country-titles'));
/* The Netlify functions bundle netlify/functions → netlify/lib → backend/src/lib,
 * and the bundler resolves every literal relative import/require statically. A
 * config that require()s a js/ sibling therefore resolves to nothing in the
 * generated backend mirror: the deploy fails with "Could not resolve
 * ./country-layer-ro.js" and the proxies throw MODULE_NOT_FOUND at runtime.
 * Guard the whole bundled tree — every relative specifier must exist next to
 * its file — and make sure both mirrors still load in a clean Node process. */
const bundledFiles=['netlify/functions','netlify/lib','backend/src/lib']
    .flatMap(dir=>fs.readdirSync(dir)
        .filter(name=>/\.(?:mjs|cjs|js)$/.test(name))
        .map(name=>dir+'/'+name));
let specifiers=0;
for (const file of bundledFiles) {
    const source=fs.readFileSync(file,'utf8');
    const specs=[
        ...source.matchAll(/\bfrom\s*(['"])(\.\.?\/[^'"]+)\1/g),
        ...source.matchAll(/\bimport\s*(['"])(\.\.?\/[^'"]+)\1/g),
        ...source.matchAll(/\brequire\(\s*(['"])(\.\.?\/[^'"]+)\1\s*\)/g)
    ].map(match=>match[2]);
    for (const spec of new Set(specs)) {
        specifiers++;
        const base=path.resolve(path.dirname(file),spec);
        const found=['','.js','.cjs','.mjs','.json','/index.js','/index.cjs','/index.mjs']
            .some(suffix=>fs.existsSync(base+suffix));
        assert(found,file+' imports '+spec+', which does not exist next to it');
    }
}
assert(specifiers>0,'the bundled function tree has relative imports to check');
for (const mirror of ['backend/src/lib/danish-layers.config.cjs','backend/src/lib/finland-layers.config.cjs']) {
    execFileSync(process.execPath,['-e','require("./'+mirror+'")'],{cwd:__dirname,stdio:'pipe'});
}
console.log('Romanian country catalogue labels audited:',audited,'layers (enabled and disabled), AL/DK/FI.');
console.log('Bundled function tree:',bundledFiles.length,'files,',specifiers,'relative imports, all resolvable.');
