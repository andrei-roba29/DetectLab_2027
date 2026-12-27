# Private Supabase bulk-import package

Status: **applied to `detectlab_global` on 2026-12-27** (staging set, 43,297 attributions). The user selected a private bulk-transfer channel; apart from the isolated schema this migration and import created, no API keys, secrets, Edge Functions, or public endpoints were created. Read-back numbers: see `reports/remote_attribution_report.md`.

## Current remote state

The read-only audit found that project `detectlab` (`dacboefvooxgsngxkavx`) contains Romanian heritage/hoard/document-extraction data, not this global settlement inventory. With the user's isolated-schema decision, a migration created `detectlab_global` and seven foundation tables. RLS is enabled and read-back grants are limited to `service_role`; no anon/authenticated grants or policies were found.

Eleven Natural Earth 1:110m boundary rows were loaded and read back as valid SRID-4326 geometries. No pre-existing Romanian, hoard, `knowledge`, or other table was changed. No global settlement/source records or country attributions have been uploaded.

## Verified local before-counts

Run `18cae031-db1f-5f6d-9b7a-24fc217e4318` passed all 12 reconciliation checks. Counts below are from the processed JSONL artifacts, not from an arbitrary target total.

| Stage | Entities | With geometry | Without geometry | Source-supplied country labels | Missing country | Missing country + geometry | Missing country + no geometry |
|---|---:|---:|---:|---:|---:|---:|---:|
| Production | 27,206 | 27,206 | 0 | 8,885 | 18,321 | 18,321 | 0 |
| Staging | 29,840 | 27,308 | 2,532 | 8,885 | 20,955 | 18,423 | 2,532 |

Missing-country production rows are Pleiades 12,477, South Levant 5,024, and DeVill 820. Missing-country staging rows are Pleiades 13,328, South Levant 5,024, and DeVill 2,603.

The staging geometry map contains 130 geometry rows for 102 entities that are not in the production geometry map. Therefore the correct staging no-geometry count is **2,532**, not 2,634; the latter resulted from using the production geometry map for both stages. All 2,532 no-geometry staging entities also lack a source country label and must remain unresolved in staging.

There are 76,937 source rows: 44,109 accepted and 32,828 rejected. Accepted rows comprise 41,475 production-candidate rows, 299 staged-blocked rows, and 2,335 staged-missing-geometry rows. There are 2,471 duplicate-review candidates and zero automatic merges. All 28,624 quality issues are review issues.

Machine-readable counts: `reports/country_coverage_before.json`.

## Private importer

`tools/private_supabase_import.py` provides two separate modes:

- `prepare` reads verified local artifacts and writes ignored SQL batches and a SHA-256 manifest. It never connects to a database.
- `apply` is a separate, explicit operation requiring `psql` and an operator-supplied private connection string. It verifies every batch hash, starts one transaction, refuses nonempty core isolated tables, loads with `ON CONFLICT DO NOTHING`, performs original-geometry PostGIS attribution, and commits only if validation passes.

The count-only dry run reported **1,031 batches / 251,696 rows / approximately 194 MiB of SQL**. The target is 250 rows or 750 KB per batch; an individual large boundary geometry can exceed that target and remains one atomic row. Expected isolated counts include five eligible ingested source-catalog entries, 29,840 settlements, 40,691 geometries, 76,937 source records, 50,930 names, 21,071 periods, 691 changes, 28,624 quality issues, 2,471 review-only duplicate candidates, and 435 Natural Earth boundary features. Held/restricted source inventories are not copied to the remote catalog; their exclusion IDs remain in the local audit and run metadata. Full batch materialization was intentionally left to the private local run to avoid adding a large generated artifact set to the workspace patch.

To materialize the package locally:

```bash
cd detectlab-global-archaeology
python tools/private_supabase_import.py prepare
```

The output is `sql/batches/detectlab_global_18cae031-db1f-5f6d-9b7a-24fc217e4318/`, ignored by Git. Inspect its `manifest.json` before applying. The full `prepare` and `apply` modes have **not** been run in this session. `apply` requires `--db-url` supplied through your local private secret mechanism; do not paste credentials into chat. PostgreSQL client tools are not installed in this sandbox, so the operator must provide `psql` or an equivalent private SQL execution channel.

The importer uses original GeoJSON/WKT geometries in EPSG:4326 and `ST_Intersects` against the pinned Natural Earth 1:10m boundaries. It does not use nearest-country fallback, does not auto-merge duplicates, does not publish settlements, and preserves source labels, disputed/multiple matches, invalid geometries, and missing geometry as review/unresolved records. Natural Earth is public domain; the pinned commit is `ca96624a56bd078437bca8184e78163e5039ad19`. File hashes and license provenance are in `data/raw/boundaries/natural_earth/provenance.json` (local, ignored).

## Validation and remaining work

Twenty-eight tests pass, including new checks for schema isolation, non-upsert batches, preflight refusal, and unresolved/disputed attribution behavior. The generated validation SQL checks expected counts, SRID, unpublished status, RLS policies, source coverage, duplicate review, missing geometry, and invalid geometry.

Local per-country site counts from the same verified run are in `reports/country_site_counts.md` (machine-readable: `reports/country_site_counts.json`); they are computed locally against the pinned 1:10m boundaries and do not replace the post-import read-back. **After-import country/continent reports are not available yet.** A private transactional apply and independent read-back verification are required before those reports can be marked complete.
