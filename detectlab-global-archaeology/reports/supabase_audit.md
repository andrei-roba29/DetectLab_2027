# Supabase read-only audit

Audit date: 2026-12-27 (UTC)  
Project: `detectlab` (`dacboefvooxgsngxkavx`)  
Region: `eu-central-1`  
Database/REST health: `ACTIVE_HEALTHY`  
PostGIS: `3.3 USE_GEOS=1 USE_PROJ=1 USE_STATS=1`

## Separate read-only queries

- Target-table existence query returned **0 rows** for all proposed `public` and `archaeology` settlement tables.
- Target-table RLS-state query returned **0 rows** because those tables do not yet exist.
- Target-table policy query returned **0 rows**; no anon/authenticated policy was found for the proposed tables.
- Two read-only `ST_IsValid`/`ST_IsValidReason` checks for the DeVill polygons with repeated consecutive vertices both returned `true` / `Valid Geometry`.

The statements above describe the read-only audit before any write. The generated `sql/schema.sql` and `sql/validation.sql` remain unexecuted. Production candidates remain pending review and unpublished; no public bulk-download endpoint was created.

## Update after target clarification — 2026-12-27

The user selected an isolated additive schema because the connected project contains Romanian heritage/hoard/document-extraction data rather than the local global inventory. A migration created schema `detectlab_global` and seven foundation tables: `import_runs`, `source_settlements`, `source_records`, `settlement_geometries`, `country_boundaries`, `country_attributions`, and `audit_events`. RLS is enabled on all seven. Read-back checks found table grants only for `service_role`; no anon/authenticated table grants or policies were found.

Eleven Natural Earth 1:110m boundary features were then loaded into `detectlab_global.country_boundaries`. Read-back checks found all eleven geometries valid and SRID 4326. No existing Romanian, hoard, `knowledge`, or other pre-existing table was altered. No global settlement/source records or country attributions have been uploaded.

The user subsequently selected a private bulk-transfer channel and paused further database writes. No API key, secret, Edge Function, or public endpoint was created. The private local importer and before-import coverage report are documented in `reports/private_bulk_import.md`; after-import counts remain pending.

## Upload gate

Before any later load, confirm the isolated schema and private transfer channel, review the source/licence and quality reports, verify batch hashes, and run the database-side validation queries in one transaction. Do not create anon/authenticated read policies or a public download endpoint. The importer refuses nonempty core isolated tables and uses `DO NOTHING`, not updates.
