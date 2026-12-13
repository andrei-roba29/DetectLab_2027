/* Shared Heritage labels. English is the fallback, not an auto-translated URL.
 * COUNTRY_LOCALE describes the principal local language of each picker country;
 * multilingual countries can use any of their official UI languages as well. */
(function (root) {
    'use strict';
    var LABELS = {
        en: ['Heritage', 'National and regional inventories', 'OSM destroyed and damaged'],
        ro: ['Patrimoniu', 'Inventare naționale și regionale', 'OSM — obiective distruse și deteriorate'],
        sq: ['Trashëgimia', 'Inventarët kombëtarë dhe rajonalë', 'OSM — objekte të shkatërruara dhe të dëmtuara'],
        ca: ['Patrimoni', 'Inventaris nacionals i regionals', 'OSM — elements destruïts i danyats'],
        hy: ['Ժառանգություն', 'Ազգային և տարածաշրջանային գույքացանկեր', 'OSM — ավերված և վնասված օբյեկտներ'],
        de: ['Kulturerbe', 'Nationale und regionale Inventare', 'OSM — zerstörte und beschädigte Objekte'],
        az: ['İrs', 'Milli və regional reyestrlər', 'OSM — məhv edilmiş və zədələnmiş obyektlər'],
        be: ['Спадчына', 'Нацыянальныя і рэгіянальныя рэестры', 'OSM — знішчаныя і пашкоджаныя аб’екты'],
        nl: ['Erfgoed', 'Nationale en regionale inventarissen', 'OSM — vernietigde en beschadigde objecten'],
        fr: ['Patrimoine', 'Inventaires nationaux et régionaux', 'OSM — éléments détruits et endommagés'],
        bs: ['Naslijeđe', 'Nacionalni i regionalni registri', 'OSM — uništeni i oštećeni objekti'],
        bg: ['Културно наследство', 'Национални и регионални регистри', 'OSM — унищожени и повредени обекти'],
        hr: ['Baština', 'Nacionalni i regionalni inventari', 'OSM — uništeni i oštećeni objekti'],
        el: ['Κληρονομιά', 'Εθνικά και περιφερειακά μητρώα', 'OSM — κατεστραμμένα και φθαρμένα αντικείμενα'],
        tr: ['Miras', 'Ulusal ve bölgesel envanterler', 'OSM — yıkılmış ve hasar görmüş öğeler'],
        cs: ['Dědictví', 'Národní a regionální soupisy', 'OSM — zničené a poškozené objekty'],
        da: ['Kulturarv', 'Nationale og regionale fortegnelser', 'OSM — ødelagte og beskadigede objekter'],
        et: ['Pärand', 'Riiklikud ja piirkondlikud registrid', 'OSM — hävinud ja kahjustatud objektid'],
        fi: ['Perintö', 'Kansalliset ja alueelliset luettelot', 'OSM — tuhoutuneet ja vaurioituneet kohteet'],
        sv: ['Kulturarv', 'Nationella och regionala inventeringar', 'OSM — förstörda och skadade objekt'],
        ka: ['მემკვიდრეობა', 'ეროვნული და რეგიონული რეესტრები', 'OSM — განადგურებული და დაზიანებული ობიექტები'],
        hu: ['Örökség', 'Országos és regionális nyilvántartások', 'OSM — elpusztult és sérült objektumok'],
        is: ['Menningararfur', 'Lands- og svæðisbundnar skrár', 'OSM — eyðilagðir og skemmdir staðir'],
        ga: ['Oidhreacht', 'Fardail náisiúnta agus réigiúnacha', 'OSM — láithreáin scriosta agus damáistithe'],
        it: ['Patrimonio', 'Inventari nazionali e regionali', 'OSM — beni distrutti e danneggiati'],
        lv: ['Mantojums', 'Valsts un reģionālie reģistri', 'OSM — iznīcināti un bojāti objekti'],
        lt: ['Paveldas', 'Nacionaliniai ir regioniniai registrai', 'OSM — sunaikinti ir apgadinti objektai'],
        lb: ['Ierwen', 'National a regional Inventairen', 'OSM — zerstéiert a beschiedegt Objeten'],
        mt: ['Wirt', 'Inventarji nazzjonali u reġjonali', 'OSM — oġġetti meqruda u bil-ħsara'],
        mk: ['Наследство', 'Национални и регионални регистри', 'OSM — уништени и оштетени објекти'],
        cnr: ['Nasljeđe', 'Nacionalni i regionalni registri', 'OSM — uništeni i oštećeni objekti'],
        no: ['Kulturarv', 'Nasjonale og regionale registre', 'OSM — ødelagte og skadede objekter'],
        pl: ['Dziedzictwo', 'Krajowe i regionalne rejestry', 'OSM — zniszczone i uszkodzone obiekty'],
        pt: ['Património', 'Inventários nacionais e regionais', 'OSM — elementos destruídos e danificados'],
        ru: ['Наследие', 'Национальные и региональные реестры', 'OSM — уничтоженные и повреждённые объекты'],
        sr: ['Наслеђе', 'Национални и регионални регистри', 'OSM — уништени и оштећени објекти'],
        sk: ['Dedičstvo', 'Národné a regionálne súpisy', 'OSM — zničené a poškodené objekty'],
        sl: ['Dediščina', 'Nacionalni in regionalni registri', 'OSM — uničeni in poškodovani objekti'],
        es: ['Patrimonio', 'Inventarios nacionales y regionales', 'OSM — elementos destruidos y dañados'],
        uk: ['Спадщина', 'Національні та регіональні реєстри', 'OSM — знищені та пошкоджені об’єкти'],
        la: ['Patrimonium', 'Inventaria nationalia et regionalia', 'OSM — res deletae et laesae']
    };
    var COUNTRY_LOCALE = {
        AL:'sq',AD:'ca',AM:'hy',AT:'de',AZ:'az',BY:'be',BE:'nl',BA:'bs',BG:'bg',
        HR:'hr',CY:'el',CZ:'cs',DK:'da',EE:'et',FI:'fi',FR:'fr',GE:'ka',DE:'de',
        GR:'el',HU:'hu',IS:'is',IE:'ga',IT:'it',XK:'sq',LV:'lv',LI:'de',LT:'lt',
        LU:'lb',MT:'mt',MD:'ro',MC:'fr',ME:'cnr',NL:'nl',MK:'mk',NO:'no',PL:'pl',
        PT:'pt',RO:'ro',RU:'ru',SM:'it',RS:'sr',SK:'sk',SI:'sl',ES:'es',SE:'sv',
        CH:'de',TR:'tr',UA:'uk',GB:'en',VA:'it'
    };
    function normalise(lang) {
        var code = String(lang || '').toLowerCase().split(/[-_]/)[0];
        return code === 'nb' || code === 'nn' ? 'no' : code;
    }
    // Explicit UI locale wins (English is always English); if the UI locale is
    // not translated, use the selected country's native language, then English.
    function locale(lang, country) {
        var code = normalise(lang);
        if (LABELS[code]) return code;
        return COUNTRY_LOCALE[String(country || '').toUpperCase()] || 'en';
    }
    function label(id, lang, country) {
        if (id === 'wikidata') return 'Wikidata';
        if (id === 'osm') return 'OSM'; // invariant in every language
        var idx = {group:0, inventories:1, damage:2}[id];
        var text = LABELS[locale(lang, country)] || LABELS.en;
        return idx === undefined ? '' : text[idx];
    }
    root.DetectLabHeritageI18n = {label:label, locale:locale, nativeLocales:COUNTRY_LOCALE, labels:LABELS};
})(window);
