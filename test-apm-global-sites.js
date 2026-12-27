'use strict';
// Real local PostgreSQL + PostGIS (PGlite) with a synthetic fixture; NO live database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const deps = createRequire(path.join(__dirname, 'tools/apm-test/package.json'));
const { PGlite } = deps('@electric-sql/pglite');
const { postgis } = deps('@electric-sql/pglite-postgis');
const api = require('./js/apm-next/apm-global-sites.js');
const sites = require('./js/apm-next/apm-sites.js');
const sql = fs.readFileSync('backend/migrations/manual/020_apm_global_settlements.sql', 'utf8');
const premium = '11111111-1111-4111-8111-111111111111';
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
(async () => {
    const db = new PGlite({ extensions: { postgis } });
    try {
        await db.exec(`CREATE EXTENSION postgis; CREATE ROLE anon; CREATE ROLE authenticated;
          CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE SCHEMA detectlab_global;
          CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
          CREATE TABLE public.profiles(id uuid PRIMARY KEY, plan text, premium_expires_at timestamptz);
          GRANT USAGE ON SCHEMA public,auth TO authenticated,anon;
          CREATE TABLE detectlab_global.source_settlements(canonical_id uuid PRIMARY KEY, display_name text, settlement_types jsonb DEFAULT '[]', source_ids jsonb DEFAULT '[]', blocking_reasons jsonb DEFAULT '[]', production_eligible boolean DEFAULT true, review_status text DEFAULT 'pending');
          CREATE TABLE detectlab_global.settlement_geometries(geometry_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), canonical_id uuid, geom geometry(Geometry,4326), location_precision text, geometry_quality text, is_representative boolean DEFAULT false);`);
        await db.query("INSERT INTO profiles VALUES ($1,'premium',now()+interval '1 day')", [premium]);
        const add = async (n, wkt, opts = {}) => {
            await db.query(`INSERT INTO detectlab_global.source_settlements(canonical_id,display_name,source_ids,production_eligible,review_status,blocking_reasons) VALUES ($1,$2,'["pleiades_gis"]',$3,$4,$5)`,
                [id(n), 'S' + n, opts.eligible !== false, opts.review || 'pending', JSON.stringify(opts.blocking || [])]);
            await db.query('INSERT INTO detectlab_global.settlement_geometries(canonical_id,geom,location_precision) VALUES ($1,ST_GeomFromText($2,4326),$3)', [id(n), wkt, opts.precision || 'precise']);
        };
        await add(1, 'POINT(33 35)');
        await add(2, 'POINT(33.1 35)', { precision: 'rough' });
        await add(3, 'POLYGON((33 35,33.01 35,33.01 35.01,33 35))');
        await add(4, 'POINT(33 35)', { eligible: false });
        await add(5, 'POINT(33 35)', { review: 'rejected' });
        await add(6, 'POINT(33 35)', { blocking: ['unlocated_place'] });
        await add(7, 'POINT(34 35)');              // about 91 km away
        await add(8, 'POINT(-179.9 0)');           // across the antimeridian
        await db.exec(sql);
        await db.exec('SET ROLE authenticated');
        const rpc = async (lat, lon) => (await db.query('SELECT apm_global_settlements_within($1,$2,50) d', [lat, lon])).rows[0].d;
        await assert.rejects(rpc(35, 33), /premium_required/);
        await assert.rejects(db.query('SELECT * FROM detectlab_global.source_settlements'), /permission denied/);
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [premium]);
        let d = await rpc(35, 33);                 // importer has not created the periods table
        assert.deepEqual(d.rows.map(r => r.name), ['S1']);
        assert.equal(d.total_in_area, 3); assert.equal(d.excluded_location, 2);
        assert.deepEqual(d.rows[0].periods, []);
        assert.deepEqual((await rpc(0, 179.9)).rows.map(r => r.name), ['S8']);
        await db.exec(`RESET ROLE; CREATE TABLE detectlab_global.staging_periods(canonical_id uuid, period_label text, period_type text, start_year int, end_year int);
          INSERT INTO detectlab_global.staging_periods VALUES ('${id(1)}','roman','occupation_phase',-30,300),('${id(1)}','abandoned','dissolution_or_abandonment',400,400); SET ROLE authenticated;`);
        d = await rpc(35, 33);
        assert.deepEqual(d.rows[0].periods, [{ end: 300, label: 'roman', start: -30 }]);

        // Provider records must survive the TRAIN filter.
        const records = await api.createProvider({ client: { rpc: async () => ({ data: d }) } }).getSites({ lat: 35, lon: 33 }, 50);
        assert.equal(records._meta.region, 'global');
        assert.match(records._meta.credits[0], /Pleiades/);
        const pool = sites.filterSites(records, { center: { lat: 35, lon: 33 }, radiusKm: 50, period: { start: 0, end: 100 }, dedupeM: -1 });
        assert.equal(pool.sites.length, 1);
        await assert.rejects(api.createProvider({ client: { rpc: async () => ({ error: { message: 'boom' } }) } }).getSites({ lat: 35, lon: 33 }, 50), /boom/);
        // Routing: Romania stays on RAN, everywhere else uses detectlab_global.
        const ui = fs.readFileSync('js/apm-next/apm-ui.js', 'utf8');
        const src = ui.slice(ui.indexOf('function settlementGetSites'), ui.indexOf('/** True when the loaded site list is the detectlab_global'));
        const stub = name => ({ createProvider: () => ({ getSites: () => name }) });
        const route = new Function('root', src + 'return settlementGetSites;')({
            DetectLabRomaniaApmSites: Object.assign(stub('ran'), { insideRomania: require('./js/apm-next/apm-romania-sites.js').insideRomania }),
            DetectLabApmGlobalSites: stub('global') });
        assert.equal(route({ lat: 46.77, lon: 23.6 }, 50, {}), 'ran');
        assert.equal(route({ lat: 35.17, lon: 33.36 }, 50, {}), 'global');
        console.log('PASS apm global settlements: RPC (PostGIS) and provider');
    } finally { await db.close(); }
})().catch(e => { console.error(e); process.exit(1); });
