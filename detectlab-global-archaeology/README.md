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
