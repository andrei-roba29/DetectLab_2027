'use strict';
// Wide search: SQL on local PostGIS, then a full synthetic TRAIN through the real pipeline and worker math.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const deps = createRequire(path.join(__dirname, 'tools/apm-test/package.json'));
const { PGlite } = deps('@electric-sql/pglite');
const { postgis } = deps('@electric-sql/pglite-postgis');
const pipeline = require('./js/apm-next/apm-pipeline.js');
const vm = require('node:vm'), providers = require('./js/apm-next/apm-providers.js'), rbush = require('./js/rbush.min.js');
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
function workerContext(post) {
    const c = { console }; c.self = c; c.postMessage = post;
    c.importScripts = (...files) => files.forEach(f => vm.runInContext(read('js/apm-next/' + f.split('?')[0]), c));
    vm.createContext(c); vm.runInContext(read('js/apm-next/apm-worker.js'), c); return c;
}
function seeded() { let seed = 4211; return () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296); }
function elevation(g) { return Float32Array.from({ length: g.w * g.h }, (_, i) => {
    const lon = g.west + (i % g.w + .5) * g.dLon, lat = g.north - (Math.floor(i / g.w) + .5) * g.dLat;
    return 300 + 100 * Math.sin(lon * 80) + 70 * Math.cos(lat * 95) + lon * 10;
}); }
class Worker {
    constructor() { this.dead = false; this.c = workerContext((m, t = []) => {
        const copy = structuredClone(m, { transfer: t }); queueMicrotask(() => { if (!this.dead) this.onmessage({ data: copy }); });
    }); }
    postMessage(m, t = []) { this.c.onmessage({ data: structuredClone(m, { transfer: t }) }); }
    terminate() { this.dead = true; this.c = null; }
}

const premium = '11111111-1111-4111-8111-111111111111';
(async () => {
    const db = new PGlite({ extensions: { postgis } });
    try {
        await db.exec(`CREATE EXTENSION postgis; CREATE ROLE anon; CREATE ROLE authenticated;
          CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE SCHEMA detectlab_global;
          CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
          CREATE TABLE public.profiles(id uuid PRIMARY KEY, plan text, premium_expires_at timestamptz);
          GRANT USAGE ON SCHEMA public,auth TO authenticated,anon;
          CREATE TABLE public.archaeological_sites_a(object_id integer, attributes jsonb, geom geometry);
          CREATE TABLE detectlab_global.source_settlements(canonical_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), display_name text, settlement_types jsonb DEFAULT '[]', source_ids jsonb DEFAULT '[]', blocking_reasons jsonb DEFAULT '[]', production_eligible boolean DEFAULT true, review_status text DEFAULT 'pending');
          CREATE TABLE detectlab_global.settlement_geometries(geometry_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), canonical_id uuid, geom geometry(Geometry,4326), location_precision text, geometry_quality text, is_representative boolean DEFAULT false);`);
        await db.query("INSERT INTO profiles VALUES ($1,'premium',now()+interval '1 day')", [premium]);
        // 100 km, 150 km and 250 km east of (46, 25).
        let i = 0;
        for (const lon of [26.3, 26.93, 28.25]) {
            i++;
            await db.query("INSERT INTO archaeological_sites_a VALUES ($1,$2,ST_SetSRID(ST_MakePoint($3,46),4326))", [i, JSON.stringify({ COORD: 'DA', NUMESIT: 'Asezare ' + i }), lon]);
            const id = (await db.query("INSERT INTO detectlab_global.source_settlements(display_name) VALUES ($1) RETURNING canonical_id", ['G' + i])).rows[0].canonical_id;
            await db.query("INSERT INTO detectlab_global.settlement_geometries(canonical_id,geom) VALUES ($1,ST_SetSRID(ST_MakePoint($2,46),4326))", [id, lon]);
        }
        await db.exec(fs.readFileSync('backend/migrations/manual/021_apm_settlements_nearest.sql', 'utf8'));
        await db.exec('SET ROLE authenticated');
        const g = () => db.query('SELECT apm_global_settlements_nearest(46,25) d');
        await assert.rejects(g(), /premium_required/);
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [premium]);
        assert.deepEqual((await g()).rows[0].d.rows.map(r => r.name), ['G1', 'G2']);
        assert.deepEqual((await db.query('SELECT apm_ran_settlements_nearest(46,25) d')).rows[0].d.rows.map(r => r.object_id), [1, 2]);
    } finally { await db.close(); }

    // Grouped percentiles: each site is ranked against its own surroundings.
    const pts = [];
    for (let k = 0; k < 2; k++) {
        for (let i = 0; i < 10; i++) pts.push({ valid: true, isSite: false, group: k, elev: 1000 * k + i, slope: 2, curv: 0, x: 0, y: 0, water: {} });
        pts.push({ valid: true, isSite: true, group: k, elev: 1000 * k + 9.5, slope: 2, curv: 0, x: 0, y: 0, water: {} });
    }
    pts.push({ valid: true, isSite: false, refOnly: true, elev: 500, slope: 1, curv: 0, x: 0, y: 0 });
    const built = pipeline.buildSampleSet(pts, { grouped: true, radiusM: 50000 });
    assert.deepEqual(built.counts, { sites: 2, background: 20 });
    const siteAlt = Array.from(built.S.y).map((y, i) => y ? built.S.vals.altitude[i] : null).filter(v => v !== null);
    assert.equal(siteAlt[0], siteAlt[1]);
    assert.deepEqual(Array.from(built.altRef), [500]);
    console.log('PASS apm widen: nearest RPCs and grouped sampling');

    // End to end: 2 sites nearby, 34 between 60 and 170 km. Synthetic DEM and water.
    const waterBoxes = [];
    providers.demPlan = () => [{ use: true, provider: { id: 'fixture-dem', label: 'Fixture DEM', nominalResM: 30, fetchBlock: async g => elevation(g) } }];
    providers.waterPlan = () => [{ use: true, provider: { id: 'fixture-water', label: 'Fixture water', fetchWater: async box => {
        waterBoxes.push(box);
        const x = (box.west + box.east) / 2 + .01;
        return { lines: [{ cls: 'small', coords: [[x, box.south], [x, box.north]] }], polygons: [], meta: {} }; } } }];
    const site = (id, lat, lon) => ({ id: String(id), name: 'S' + id, lat, lon, type: 'settlement', positionAccuracy: 5, source: 'csv', periods: [] });
    const near = [site(1, 46.01, 25.01), site(2, 45.99, 24.98)];
    const far = Array.from({ length: 34 }, (_, i) => site(10 + i, 46 + ((i % 5) - 2) * .12, 25.8 + i * .045));
    const c = { module: { exports: {} }, require: id => require(path.join(__dirname, 'js/apm-next', id)), console,
        Promise, Map, Set, Date, Math, Float32Array, Float64Array, Uint8Array, Int32Array, Uint32Array, Uint8ClampedArray,
        setTimeout, clearTimeout, setInterval, clearInterval, performance, Worker,
        computeArcheoExclusionMask: async g => ({ mask: new Uint8Array(g.w * g.h), stats: { unknown: 0 } }) };
    vm.runInNewContext(read('js/apm-next/apm-pipeline.js'), c);
    let widened = 0; const session = {};
    const all = near.concat(far);
    const result = await c.module.exports.runTrain(session, { centre: { lat: 46, lon: 25 }, records: near, radiusKm: 1, minSlopeDeg: .5,
        smoothDem: true, includeDrainage: false, waterClasses: ['small'], cacheInputs: false, token: { cancelled: false },
        widenSites: async () => { widened++; return all.slice(); } });
    session.worker.terminate();
    assert.equal(widened, 1);
    assert.equal(result.diagnostics.sitesInAreaBeforeExclusions, 30);
    assert(result.diagnostics.sitesUsed >= 28, 'sites used ' + result.diagnostics.sitesUsed);
    assert(result.warnings.some(w => w.key === 'warn.widened'));
    assert(waterBoxes.length > 3, 'water fetched around distant sites');
    console.log('PASS apm widen: end-to-end TRAIN', JSON.stringify({ sites: result.diagnostics.sitesUsed, background: result.diagnostics.backgroundUsed, waterQueries: waterBoxes.length }));
})().catch(e => { console.error(e); process.exit(1); });
// A failing wide search leaves the ordinary outcome in place.
pipeline.runTrain({}, { centre: { lat: 46, lon: 25 }, records: [], category: 'settlements', token: { cancelled: false },
    widenSites: () => Promise.reject(new Error('function does not exist')) }).then(() => assert.fail('expected too few sites'),
    e => { assert.notEqual(e.message, 'function does not exist'); console.log('PASS apm widen: failure falls back (' + (e.key || e.message) + ')'); });
