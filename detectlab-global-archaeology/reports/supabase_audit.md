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

No schema, migration, insert, update, delete, API-key, secret, or edge-function operation was performed. The generated `sql/schema.sql` and `sql/validation.sql` have not been applied. Production candidates remain pending review and unpublished; no public bulk-download endpoint was created.

## Upload gate

A separate reviewed migration and load are still required. Before executing them, confirm the target schema is still unchanged, review the source/licence and quality reports, and run the database-side validation queries after loading. Do not create anon/authenticated read policies or a public download endpoint as part of the initial import.
