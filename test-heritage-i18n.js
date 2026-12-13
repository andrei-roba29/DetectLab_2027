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
    assert.equal(i18n.locale('xx', country), native, 'unsupported UI language should fall back to native');
}
assert.equal(i18n.label('inventories','fr','DE'), 'Inventaires nationaux et régionaux');
assert.equal(i18n.label('inventories','de-DE','FR'), 'Nationale und regionale Inventare');
assert.equal(i18n.label('group','xx','RO'), 'Patrimoniu');
assert.equal(i18n.label('damage','xx','FR'), 'OSM — éléments détruits et endommagés');
assert.equal(i18n.label('group','xx',null), 'Heritage');
console.log('Heritage English + native labels for all 50 picker countries; OSM invariant: OK');
