# Database schema and import controls

`schema.sql` is an additive PostgreSQL/PostGIS schema for private staging, review metadata, and unpublished production-candidate tables. `validation.sql` is generated for the current ETL run and compares every loaded table with the run summary.

Generate both files without executing them:

```bash
cd detectlab-global-archaeology
PYTHONPATH=src python -m detectlab_archaeology sql
```

To render bounded insert batches and report their counts without database access:

```bash
PYTHONPATH=src python -m detectlab_archaeology sql --counts
```

Before any upload, a reviewer must confirm:

1. The run summary and all reconciliation checks pass for the intended code and registry fingerprints.
2. Source licences, attribution, field allowlists, and held-source exclusions have been reviewed.
3. Staging-only and blocked lineage is not included in public production tables.
4. The target Supabase project and existing tables/RLS policies have been audited separately.
5. Production rows remain unpublished and no anon/authenticated read policy or public bulk-download endpoint is created.

The schema enables RLS and revokes table privileges from `PUBLIC`, `anon`, and `authenticated`; only `service_role` is granted access. No anon/authenticated policies are intentional. The SQL files have not been applied as a migration: no schema or data statement is executed by the ETL or export commands.
