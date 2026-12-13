/* Curated Romanian panel labels for the three country-owned catalogues.
 * IDs, upstream names, attribution, descriptions and endpoint parameters are
 * untouched. The English source remains the fallback for unknown locales. */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DetectLabCountryLayerRo = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';
    var titles = {
        AL: {
            ortho_76_86_25k:'Ortofotoplan 1976–1986 (1:25.000)', orto_94:'Ortofotoplan 1994',
            ortho_2007:'Ortofotoplan 2007',
            ortho_2015:'Ortofotoplan 2015', ortho_2015_20cm:'Ortofotoplan 2015 (20 cm)',
            ortho_2015_8cm:'Ortofotoplan 2015 (8 cm)', ortho_cir:'Ortofotoplan în infraroșu color (CIR)',
            ortho_cir_8cm:'Ortofotoplan în infraroșu color (CIR, 8 cm)',
            ortho_2018:'Ortofotoplan 2018', ortho_2001:'Ortofotoplan 2001',
            ortho_1999:'Ortofotoplan 1999', ortho_1957:'Ortofotoplan 1957',
            ortho_1976_1980:'Ortofotoplan 1976–1980', ortho_durres_1986:'Ortofotoplan Durrës 1986',
            hillshade_2015:'Relief umbrit 2015', dsm_hill:'Relief umbrit al modelului suprafeței (DSM)',
            cadastral_zone:'Zone cadastrale', cadastral_parcels:'Parcele cadastrale',
            cadastral_parcels_ashk:'Parcele cadastrale (ASHK)',
            italiane_100k:'Hărți italiene (1:100.000)', krgjsh_25k:'Hartă KRGJSH (1:25.000)',
            water_course:'Legături între cursurile de apă',
            planned_areas_dcm347:'Zone planificate (Hotărârea 347)',
            mining_hazard_dcm726:'Zone miniere periculoase (Hotărârea 726)',
            mining_hazard_dcm347:'Zone miniere periculoase (Hotărârea 347)',
            old_mining_areas:'Vechi zone miniere', mineral_resources:'Resurse minerale',
            mining_permits:'Permise de exploatare minieră'
        },
        DK: {
            dtk25:'Danemarca · hartă topografică DTK25 (1:25.000)',
            orto:'Danemarca · ortofotoplan GeoDanmark (primăvara)',
            naturtyper:'Danemarca · tipuri de arii naturale protejate (NBL § 3)',
            osm:'Danemarca · OpenStreetMap',
            'historic-witx':'Danemarca · hartă istorică (videnskaberne)',
            fortidsminder:'Danemarca · monumente antice protejate (suprafețe)',
            fortidsminder_punkt_fredet:'Monumente antice protejate',
            fortidsminder_punkt_ikkefredet:'Monumente antice neprotejate',
            fortidsminder_areal_alle:'Descoperiri și monumente antice (toate suprafețele)',
            fortidsminder_areal_adm:'Descoperiri și monumente antice (zone administrative)',
            fortidsminder_areal_ka:'Descoperiri și monumente antice (zone de patrimoniu)',
            fortidsminder_areal_beskyttelse:'Descoperiri și monumente antice (zone de protecție)',
            fortidsminder_areal_marin:'Descoperiri și monumente antice (zone marine)',
            fortidsminder_linie_alle:'Descoperiri și monumente antice (toate liniile)',
            fortidsminder_linje_fredet:'Monumente antice protejate (linii)',
            fortidsminder_linie_marin:'Descoperiri și monumente antice (linii marine)',
            lidar_hillshade_historik:'Relief umbrit LiDAR 1,6 m (DHM historik)',
            lidar_quickdhm_exaggerated:'Relief umbrit LiDAR, teren exagerat (quickDHM)',
            lidar_dhm_terrain_hillshade:'Relief umbrit LiDAR al terenului (DHM)',
            lidar_dhm_surface_hillshade:'Relief umbrit LiDAR al suprafeței (DHM)',
            hist_hoeje:'Planșe topografice de detaliu 1842–1899',
            hist_lave:'Planșe topografice 1901–1971',
            hist_preussen:'Planșe topografice prusace 1877–1920',
            topo4cm_1953_1976:'Hartă topografică 1953–1976',
            topo4cm_1980_2001:'Hartă topografică 1980–2001',
            witx_fundogfortidsminder_areal:'WITX · Descoperiri și monumente antice (suprafețe, dezactivat)',
            witx_fundogfortidsminder:'WITX · Descoperiri și monumente antice (dezactivat)'
        },
        FI: {
            'mml-hillshade':'Finlanda · relief umbrit LiDAR MML',
            maastokartta:'Finlanda · hartă topografică (maastokartta)',
            'hkp-rajat':'Finlanda · limite cadastrale',
            'hkp-tunnukset':'Finlanda · identificatori de proprietate (etichete)',
            'syke-rakennussuojelu-kohde':'Finlanda · patrimoniu construit protejat, situri (SYKE)',
            'syke-rakennussuojelu-alue':'Finlanda · patrimoniu construit protejat, zone (SYKE)',
            'syke-ps-eramaa':'Finlanda · zone sălbatice (SYKE INSPIRE)',
            'syke-ps-valtion-luonnonsuojelu':'Finlanda · arii naturale protejate de stat (SYKE INSPIRE)',
            'syke-ps-yksityismaiden-luonnonsuojelu':'Finlanda · arii naturale protejate private (SYKE INSPIRE)',
            'syke-ps-natura-sci':'Finlanda · situri Natura 2000 de importanță comunitară propuse (SYKE)',
            'syke-ps-natura-sac':'Finlanda · arii speciale de conservare Natura 2000 (SYKE)',
            'syke-ps-natura-spa':'Finlanda · arii de protecție specială avifaunistică Natura 2000 (SYKE)',
            'syke-ps-asetus-valtion':'Finlanda · clădiri de stat protejate, situri (SYKE INSPIRE)',
            'syke-ps-asetus-valtion-alue':'Finlanda · clădiri de stat protejate, zone (SYKE INSPIRE)',
            'syke-ps-kirkkolaki':'Finlanda · situri protejate prin Legea bisericilor (SYKE INSPIRE)',
            'syke-ps-ortodoksikirkko':'Finlanda · situri protejate prin Legea Bisericii Ortodoxe (SYKE INSPIRE)',
            'syke-ps-rakennusperintolaki':'Finlanda · situri protejate prin Legea patrimoniului construit (SYKE INSPIRE)',
            'syke-ps-rakennusperintolaki-alue':'Finlanda · zone protejate prin Legea patrimoniului construit (SYKE INSPIRE)',
            'mj-kiinteat-pisteet':'Vestigii arheologice imobile · puncte',
            'mj-kiinteat-alakohteet':'Vestigii arheologice imobile · sub-situri',
            'mj-kiinteat-alueet':'Vestigii arheologice imobile · zone',
            'mj-mahdolliset-pisteet':'Posibile vestigii arheologice · puncte',
            'mj-mahdolliset-alakohteet':'Posibile vestigii arheologice · sub-situri',
            'mj-mahdolliset-alueet':'Posibile vestigii arheologice · zone',
            'mj-poistetut-pisteet':'Vestigii arheologice imobile radiate · puncte',
            'mj-poistetut-alakohteet':'Vestigii arheologice imobile radiate · sub-situri',
            'mj-poistetut-alueet':'Vestigii arheologice imobile radiate · zone',
            'mj-loytopaikat-pisteet':'Locuri de descoperire · puncte',
            'mj-loytopaikat-alakohteet':'Locuri de descoperire · sub-situri',
            'mj-loytopaikat-alueet':'Locuri de descoperire · zone',
            'mj-luonnonmuodostumat-pisteet':'Formațiuni naturale · puncte',
            'mj-luonnonmuodostumat-alakohteet':'Formațiuni naturale · sub-situri',
            'mj-luonnonmuodostumat-alueet':'Formațiuni naturale · zone',
            'mj-muut-pisteet':'Alte obiective · puncte',
            'mj-muut-alakohteet':'Alte obiective · sub-obiective',
            'mj-muut-alueet':'Alte obiective · zone',
            'mv-rakennusperinto-piste':'Finlanda · registrul clădirilor protejate, situri (Museovirasto)',
            'mv-rakennusperinto-alue':'Finlanda · registrul clădirilor protejate, zone (Museovirasto)',
            'aland-fornminnen':'Åland · monumente antice',
            'aland-skyddsomraden':'Åland · zone de protecție a monumentelor',
            'aland-maritima':'Åland · monumente antice maritime',
            'aland-krigstida':'Åland · vestigii din perioada războaielor',
            'local-rky-alue':'Finlanda · RKY medii construite de importanță națională · zone (fișier local)',
            'local-rky-piste':'Finlanda · situri RKY (fișier local)',
            'local-rky-viiva':'Finlanda · linii RKY (fișier local)',
            'local-vark-alue':'Finlanda · medii culturale arheologice VARK · zone (fișier local)',
            'local-vark-piste':'Finlanda · centroizi VARK (fișier local)',
            'mj-havaintokohteet':'Situri / obiecte observate (blocat)',
            'mj-muut-kulttuuriperintokohteet':'Alte situri de patrimoniu cultural (blocat)',
            'local-arkeologiset-alakohteet':'Sub-situri arheologice, puncte (fișier local · duplicat)',
            'local-suojellut-alue':'Clădiri protejate, zone (Supabase · duplicat)',
            'local-suojellut-piste':'Clădiri protejate, puncte (Supabase · duplicat)'
        }
    };
    // Years are data, not words: preserve the value displayed in every locale.
    function title(country, id, english) {
        if (country === 'DK' && /^orto_(?:sommer|foraar)_\d{4}$/.test(id)) {
            return /^orto_foraar_/.test(id) ? 'Ortofotoplan de primăvară ' + id.slice(-4) : english;
        }
        return titles[country] && titles[country][id] || null;
    }
    var groups = {
        AL:{orthophotos:'Ortofotoplanuri',lidar:'LiDAR',cadastre:'Cadastru',maps:'Hărți',
            environment:'Mediu',planning:'Urbanism și minerit'},
        DK:{lidar:'LiDAR',heritage:'Patrimoniu',historical:'Hărți istorice',
            'other-maps':'Alte hărți',orthophoto:'Ortofotoplanuri'},
        FI:{terrain:'Teren',cadastral:'Cadastru',protected:'Situri protejate',
            aland:'Åland',local:'Fișiere locale (Supabase)'}
    };
    function apply(country, config) {
        (config.layers || []).forEach(function (layer) {
            var translated = title(country, layer.id, layer.title && layer.title.en);
            if (translated && layer.title) layer.title.ro = translated;
        });
        (config.sections || config.panelGroups || config.groups || []).forEach(function (group) {
            var label = groups[country] && groups[country][group.id];
            if (label) {
                if (group.title && typeof group.title === 'object') group.title.ro = label;
                if (group.label && typeof group.label === 'object') group.label.ro = label;
            }
        });
        if (country === 'AL' && config.groupLabel) config.groupLabel.ro = 'Albania · geoportal ASIG';
        if (country === 'FI') {
            var subgroups = {
                built:'Patrimoniu construit (legislație specială) — SYKE',
                'inspire-nature':'Conservarea naturii și zone sălbatice — SYKE INSPIRE',
                'inspire-natura':'Natura 2000 — SYKE INSPIRE',
                'inspire-built':'Patrimoniu construit protejat prin legi speciale — SYKE INSPIRE',
                rakennusperinto:'Clădiri protejate — registrul Museovirasto',
                kiiteat:'Vestigii arheologice imobile',
                mahdolliset:'Posibile vestigii arheologice',
                poistetut:'Vestigii arheologice imobile radiate',
                loytopaikat:'Locuri de descoperire',
                havainnot:'Situri / obiecte observate',
                luonnonmuodostumat:'Formațiuni naturale',
                muut_kulttuuri:'Alte situri de patrimoniu cultural',
                muut:'Alte obiective'
            };
            Object.keys(config.SUBGROUP_LABELS || {}).forEach(function (id) {
                if (subgroups[id]) config.SUBGROUP_LABELS[id].ro = subgroups[id];
            });
            (config.REGISTER_CATEGORIES || []).forEach(function (category) {
                if (category.label && subgroups[category.id]) category.label.ro = subgroups[category.id];
            });
        }
        return config;
    }
    return {title:title, titles:titles, groups:groups, apply:apply};
});
