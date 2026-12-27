# DetectLab global archaeological-settlement ETL

This isolated scaffold normalizes selected archaeological-settlement sources into auditable staging and production-candidate JSONL artifacts. It does **not** create a public bulk-download endpoint and does not automatically connect to or write a database.

## Controls

- Raw, staging, and production-candidate data are separate. Raw acquisitions and `data/processed/` are local generated data and are ignored by Git.
- Only sources marked `ingest: true` in `config/source_registry.json` are read. Non-commercial, share-alike, rights-conflicted, and unresolved-licence sources are rejected by the registry guard.
- Settlement eligibility is source-specific and explicit. Broad archaeological-site labels alone are not settlement evidence.
- Occupation phases, existence windows, name/location attestation bounds, and abandonment/change events remain distinct. Original year expressions and year systems are retained; unknown or unsupported dates are not guessed.
- Geometries are WGS84. Representative and rough locations retain precision/association flags. Source Z/M values are recorded as warnings and removed consistently from normalized 2D WKT/GeoJSON.
- Deduplication produces review candidates only. No automatic merges are performed.
- Production-candidate rows remain `review_status=pending` and `publication_status=unpublished`. Uploading requires a separate review and an explicit database operation.

## Reproduce locally

Python 3.11+ is sufficient for the standard-library ETL and tests. The optional `pyproj` requirement is not needed by the dependency-free parsers.

```bash
cd detectlab-global-archaeology
PYTHONPATH=src python -m unittest discover -s tests -v
PYTHONPATH=src python -m detectlab_archaeology etl --export
python tools/audit_acquisition.py
PYTHONPATH=src python -m detectlab_archaeology sql
```

`etl` writes `data/processed/`; `--export` additionally writes review-only files under `exports/` and reports under `reports/`. The `sql` command writes `sql/schema.sql` and `sql/validation.sql` but executes no SQL. Use `sql --counts` to render and count bounded insert batches locally without executing them.

## Outputs

- `data/processed/staging/`: all provisional canonical groups, including blocked or geometry-missing groups.
- `data/processed/production/`: geometry-bearing production candidates only; still pending review and unpublished.
- `source_records.jsonl`: source-row decisions and lineage. Public lineage selection includes only accepted rows belonging to production canonical groups.
- `quality_issues.jsonl`, `dedup_candidates.jsonl`: review findings and possible matches, not accepted merges.
- `source_inventory.json`, `artifact_manifest.json`, `attribution.json`, `run_summary.json`: per-run hashes, counts, licences, and reconciliation checks.
- `exports/settlements.geojson`, `exports/settlement_periods.csv`, `exports/attribution.txt`: local review exports, never a public service.
- `reports/`: run, source/licence, quality, acquisition, and validation summaries.

The exact source-specific eligibility and held-source decisions are recorded in `config/source_registry.json` and `reports/source_audit.md`. Raw files remain available locally for verification but are not committed.

## Reproduce and apply the database package on your own machine

Raw inputs, boundary files, and `data/processed/` are ignored by Git, so a fresh clone has no data. Recreate the exact verified run, then apply it privately — nothing here runs in an automated environment:

```bash
# 0. prerequisites: Python 3.11+, git, and a PostgreSQL client (`psql`)
cd detectlab-global-archaeology

# 1. restore the pinned raw sources (GitHub, hash-verified)
python tools/restore_acquisition.py

# 2. fetch the pinned Natural Earth boundaries used for country attribution
python tools/fetch_boundaries.py

# 3. rebuild the verified artifacts (expected run id 18cae031-db1f-5f6d-9b7a-24fc217e4318)
PYTHONPATH=src python -m detectlab_archaeology etl --export

# 4. render the SQL batches and manifest (no database access)
python tools/private_supabase_import.py prepare

# 5. apply in one transaction through your private connection string
python tools/private_supabase_import.py apply \
  --output sql/batches/detectlab_global_18cae031-db1f-5f6d-9b7a-24fc217e4318 \
  --db-url "$DETECTLAB_DB_URL"
```

`DETECTLAB_DB_URL` is the Supabase **Project Settings → Database → Connection string → URI** value (`postgresql://postgres:…@db.<ref>.supabase.co:5432/postgres`, or the session pooler URI on IPv4-only networks). Keep it in your own secret store or shell environment; never commit it or paste it into chat. `apply` verifies every batch hash, refuses non-empty core tables, loads with `ON CONFLICT DO NOTHING`, runs the PostGIS attribution from the original geometries, and commits only if the validation queries pass. Expected totals: 251,696 rows in 1,031 batches across 14 isolated `detectlab_global` objects.

### When the target volume is tight

`apply` runs the whole package in one transaction by default, which also means one long WAL stream.
If Postgres answers `could not extend file …: No space left on device`, the target volume is full —
the load is rolled back and nothing is left half-written. Options, cheapest first:

```bash
# 1. commit one transaction per table so WAL and table growth recycle between phases
python tools/private_supabase_import.py apply --phased \
  --output sql/batches/detectlab_global_18cae031-db1f-5f6d-9b7a-24fc217e4318 \
  --db-url "$DETECTLAB_DB_URL"

# 2. load only part of the package (attribution and validation are skipped)
python tools/private_supabase_import.py apply --phased \
  --only source_settlements,settlement_geometries,country_boundaries \
  --output sql/batches/detectlab_global_18cae031-db1f-5f6d-9b7a-24fc217e4318 \
  --db-url "$DETECTLAB_DB_URL"
```

Phased phases are ordered schema → tables → attribution → validation. If a later phase fails, earlier
phases stay committed; rows remain `unpublished`/`pending` and every batch uses `ON CONFLICT DO NOTHING`,
so the same command can simply be re-run to resume. The single-transaction mode remains the default and
is still the right choice whenever the volume has room.
