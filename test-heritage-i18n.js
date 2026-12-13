#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const root = {};
vm.runInNewContext(fs.readFileSync('js/heritage-i18n.js', 'utf8'), {window:root});
const i18n = root.DetectLabHeritageI18n;
const picker = fs.readFileSync('js/globe-country-picker.js', 'utf8');
const block = picker.slice(picker.indexOf('var NAMES = {'), picker.indexOf('    };', picker.indexOf('var NAMES = {')));
const countries = [...block.matchAll(/^        ([A-Z]{2}):/gm)].map(m => m[1]);
assert.equal(countries.length, 50);
assert.deepEqual(countries.filter(c => !i18n.nativeLocales[c]), []);
for (const country of countries) {
    const native = i18n.nativeLocales[country];
    assert(i18n.labels[native], 'missing native labels for ' + country + ' / ' + native);
    for (const id of ['group','inventories','damage']) {
        const local = i18n.label(id, native, country);
        assert(local && typeof local === 'string', 'missing ' + id + ' in ' + native);
        assert.equal(i18n.label(id, 'en', country), i18n.label(id, 'en', 'GB'), 'English should not change by country');
    }
    assert.equal(i18n.label('osm', native, country), 'OSM');
    assert.equal(i18n.label('osm', 'en', country), 'OSM');
    assert.equal(i18n.label('wikidata', native, country), 'Wikidata');
    assert.equal(i18n.locale('xx', country), 'en', 'unsupported UI language must not follow country');
}
assert.equal(i18n.label('inventories','fr','DE'), 'Inventaires nationaux et régionaux');
assert.equal(i18n.label('inventories','de-DE','FR'), 'Nationale und regionale Inventare');
assert.equal(i18n.label('group','xx','RO'), 'Heritage');
assert.equal(i18n.label('damage','xx','FR'), i18n.label('damage','en','GB'));
assert.equal(i18n.label('group','xx',null), 'Heritage');
const html = fs.readFileSync('index.html', 'utf8');
const uiLangs = [...new Set([...html.matchAll(/(?:class="lang-option"|class="pwa-drop-item pwa-drop-subitem(?: selected)?") data-lang="([a-z]+)"/g)].map(m => m[1]))];
assert(uiLangs.length >= 25, 'check the entire desktop and PWA language menus');
for (const lang of uiLangs) {
    assert(i18n.labels[lang], 'missing UI translation: ' + lang);
    for (const id of ['group','inventories','damage']) {
        assert(i18n.label(id,lang,'DK'), 'missing ' + id + ' in ' + lang);
        assert.equal(i18n.label(id,lang,'RO'),i18n.label(id,lang,'DK'),
            id + ' must depend on UI language, not the chosen country');
    }
}
assert.equal(i18n.label('inventories','en','DE'),'National and regional inventories');
assert.equal(i18n.label('inventories','de','DE'),'Nationale und regionale Inventare');
const css=fs.readFileSync('css/heritage-global.css','utf8');
assert(css.includes("font-family: 'Outfit', sans-serif") && css.includes('font-size: 0.76rem'));
assert(!css.includes('heritage-global-native'));
console.log('Heritage single-language labels in all UI locales and matching panel typography: OK');
