# Remote attribution and country/continent report

Run `18cae031-db1f-5f6d-9b7a-24fc217e4318`, applied to schema `detectlab_global` in the private Supabase
project `dacboefvooxgsngxkavx`. Every number below was read back **from the remote database**, not computed
locally. Stage: **staging set (29,840 settlements)**, the full isolated inventory.

- Geography: pinned Natural Earth 1:10m admin-0 boundaries (`nvkelso/natural-earth-vector` @ `ca96624a…`), 258 rows.
- `ORIGINAL_SOURCE` = country label supplied by the source record, copied verbatim.
- `SPATIAL_JOIN` = calculated PostGIS `ST_Intersects` result in EPSG:4326.
- `UNRESOLVED` = no country assigned. No nearest-country fallback, ever.

## Load state

| Table | Rows | Expected | |
|---|---:|---:|---|
| `source_catalog` | 5 | 5 | ok |
| `import_runs` | 1 | 1 | ok |
| `source_records` | 76,937 | 76,937 | ok |
| `source_settlements` | 29,840 | 29,840 | ok |
| `settlement_geometries` | 40,691 | 40,691 | ok |
| `staging_names` | 50,930 | 50,930 | ok |
| `staging_periods` | 21,071 | 21,071 | ok |
| `staging_changes` | 691 | 691 | ok |
| `quality_issues` | 28,600 | 28,600 | ok (see note) |
| `dedup_candidates` | 2,471 | 2,471 | ok |
| `country_boundaries` | 435 | 435 | ok (11 pre-existing 1:110m rows kept) |
| `country_attributions` | 43,297 | — | derived |

`quality_issues` note: the export holds 28,624 lines but only 28,600 distinct `issue_id`s. Nineteen ids repeat
2–4 times and the repeated records are byte-identical, so `issue_id` (primary key, `ON CONFLICT DO NOTHING`)
keeps one row per issue identity. No field differs between any duplicates, so nothing is lost. `prepare` now
reports this as `quality_issue_dedup`.

Entity coverage: all 29,840 settlements (100%) have at least one attribution row.

## Attribution by method and status

| Method | Status | Rows | Entities |
|---|---|---:|---:|
| `ORIGINAL_SOURCE` | ATTRIBUTED | 8,885 | 8,885 |
| `SPATIAL_JOIN` | ATTRIBUTED | 27,516 | 15,407 |
| `SPATIAL_JOIN` | DISPUTED | 2,415 | 2,107 |
| `UNRESOLVED` | UNRESOLVED | 4,481 | 3,520 |

**Separation is intact:** zero entities carry both a source label and a spatial match, so the two methods never
compete for the same settlement. `ORIGINAL_SOURCE` rows carry no geometry id by design — they never joined a
polygon.

Unresolved detail:

| Reason | Rows | Entities |
|---|---:|---:|
| Missing original geometry; retained in staging | 2,532 | 2,532 |
| No 1:10m boundary intersection; no nearest-country fallback | 1,949 | 988 |

## Geometry accounting (40,691 geometries)

| Outcome | Geometries | Share |
|---|---:|---:|
| Matched at least one 1:10m boundary | 29,855 | 73.4% |
| Tested, no boundary intersection (unresolved) | 1,949 | 4.8% |
| Not tested — entity already carries a source label | 8,887 | 21.8% |

41 geometries intersect more than one boundary; those produce the 117 `match_count > 1` rows (2,415
`DISPUTED` rows) instead of a silent pick.

## Calculated country distribution (spatial, attributed entities)

85 countries across 3 continents.

| Country | Continent | Entities |
|---|---|---:|
| Palestine | Asia | 3,234 |
| Turkey | Asia | 1,584 |
| Greece | Europe | 1,332 |
| Italy | Europe | 1,326 |
| Tunisia | Africa | 895 |
| Austria | Europe | 860 |
| Algeria | Africa | 795 |
| France | Europe | 756 |
| Spain | Europe | 683 |
| Syria | Asia | 322 |
| Iran | Asia | 293 |
| Iraq | Asia | 286 |
| Germany | Europe | 237 |
| India | Asia | 222 |
| United Kingdom | Europe | 192 |
| Libya | Africa | 187 |
| Russia | Europe | 185 |
| Afghanistan | Asia | 143 |
| Romania | Europe | 130 |
| Jordan | Asia | 125 |

Continent totals (spatial, attributed entities): Asia 8,890 · Europe 6,606 · Africa 1,994.

## Source-supplied label distribution (verbatim, not calculated)

| Source label | Entities |
|---|---:|
| United States | 2,703 |
| Cyprus | 1,274 |
| Turkey | 1,195 |
| Greece | 1,106 |
| Italy | 398 |
| Spain | 312 |
| Canada | 265 |
| France | 227 |
| Romania | 128 |
| Egypt | 72 |
| Bulgaria | 65 |
| Portugal | 64 |
| Germany | 63 |
| Russia | 62 |
| Australia | 58 |

`continent` is deliberately `NULL` on these rows (8,885 of them): assigning a continent would mean deriving it
from the label rather than copying it, which would mix calculated data into the source-label channel. Fill it
later through a documented label→continent mapping table if reports need it, never by geometry.

Note the label channel contains the low-quality source labels this exercise expects (`United States` 2,703,
`Cyprus` 1,274 with no spatial verification). They stay exactly as supplied and are visibly separate from the
calculated rows.

## Known gaps

1. **Egypt has no spatial matches.** Exactly one 1:10m polygon is invalid: `ne10:EGY:1159320575` (ring
   self-intersection near 35.621°E 23.139°N). It is excluded from the join, so ~1,090 point geometries that
   fall inside the Egyptian polygon are resolved as `UNRESOLVED` instead of being snapped to Libya, Sudan or
   Israel. This is the intended behaviour of the no-fallback rule; enabling `ST_MakeValid` for the one broken
   polygon is a separate, explicit decision (it changes the boundary geometry used for matching).
2. Two 1:110m polygons are invalid (`ne110:SDN`, `ne110:USA`); they are unused by attribution (1:10m is the
   attribution dataset) but remain loaded as pinned evidence.
3. 3,520 entities remain `UNRESOLVED` (2,532 without any geometry, 988 without a boundary intersection).

## Reproduce

```bat
set "PATH=C:\Program Files\PostgreSQL\18\bin;%PATH%"
python3 tools\private_supabase_import.py derive --output sql\batches\detectlab_global_18cae031-db1f-5f6d-9b7a-24fc217e4318
python3 tools\private_supabase_import.py apply --phased --resume --output sql\batches\detectlab_global_18cae031-db1f-5f6d-9b7a-24fc217e4318 --db-url "%DETECTLAB_DB_URL%"
```

The apply is idempotent (`ON CONFLICT DO NOTHING`, never updates), so a re-run after any interruption only
re-asserts the same state.
