# Archaeological settlement ETL — verified run report

Run ID: `18cae031-db1f-5f6d-9b7a-24fc217e4318`  
Code SHA-256: `d8020baccbe13bbdc6fe2ac40b4305043f8e7590e056b48585552b9f79a39be9`  
Registry SHA-256: `21a7300d7a52855eaecf9e120dbe09e2351ea80be46dbb86fb5eb3202d5102d7`  
Reconciliation: **PASS**  
Completed: 2026-12-27T15:41:51.130167+00:00

## Source-row and entity counts

Counts below are computed from this run, not copied from website headlines.

| Source | Rows read | Accepted rows | Rejected rows | Candidate entities | Production candidates | Staged only |
|---|---:|---:|---:|---:|---:|---:|
| cyprus_settlements | 8766 | 7240 | 1526 | 1262 | 1262 | 0 |
| devill_metadata | 3811 | 2603 | 1208 | 2603 | 820 | 1783 |
| ghost_towns_wikidata | 7623 | 7623 | 0 | 7623 | 7623 | 0 |
| pleiades_gis | 42464 | 13328 | 29136 | 13328 | 12477 | 851 |
| south_levant_habitation | 14273 | 13315 | 958 | 5024 | 5024 | 0 |

## Canonical and related records

- Provisional canonical groups: **29840**
- Geometry-bearing production candidates: **27206**
- Staged-only candidates: **2634**
- Automatic merges: **0** (deduplication remains review-only)
- Source rows: **76937** (44109 accepted, 32828 rejected)

| Output | Settlements | Names | Periods | Geometries | Changes |
|---|---:|---:|---:|---:|---:|
| production | 27206 | 47245 | 20950 | 40561 | 570 |
| staged_only | 2634 | 3685 | 121 | 130 | 121 |
| staging | 29840 | 50930 | 21071 | 40691 | 691 |

## Geometry and chronology coverage

- Candidate entities with geometry: **27308**; without geometry: **2532**
- Valid geometry rows: **40691**; representative rows: **12591**
- Entities with normalized chronology: **15413**; with any source chronology: **15588**
- Occupation phase rows: **20555**; existence-window rows: **516**
- Name attestation-bound rows: **17523**; geometry attestation-bound rows: **12699**
- Change/abandonment rows: **691**; unverified year-convention rows: **175**

## Quality dimensions

Total quality issues: **28624**. These are review findings, not automatic rejections.

| Dimension | Issues |
|---|---:|
| accuracy | 3445 |
| completeness | 3689 |
| consistency | 6510 |
| provenance | 169 |
| temporal | 14507 |
| validity | 304 |

## Deduplication

Review candidates: **2471**; automatic merges: **0**.

| Method | Candidates |
|---|---:|
| close_proximity_with_name_similarity | 631 |
| exact_name_within_25km | 1721 |
| fuzzy_name_within_2km | 119 |

## Reconciliation checks

| Check | Result |
|---|---|
| source_row_reconciliation | PASS |
| candidate_entity_reconciliation | PASS |
| public_source_lineage_matches_production | PASS |
| production_entities_have_geometry | PASS |
| production_related_record_lineage | PASS |
| related_record_provenance | PASS |
| unique_source_record_ids | PASS |
| restricted_and_mixed_fields_excluded | PASS |
| normalized_geometry_reparse | PASS |
| attestation_bounds_not_mislabelled_as_phases | PASS |
| production_rows_unpublished_pending_review | PASS |
| deduplication_is_review_only | PASS |

## Interpretation limits

- Production candidates have valid geometry but remain pending review and unpublished.
- Representative/rough points are not exact site locations; accuracy and precision remain separate fields.
- Pleiades attestation bounds are not occupation phases. DeVill four-date windows are not exact dates.
- Ghost dissolution integers retain an unspecified year convention and are not silently converted.
- Ghost eligibility requires explicit settlement evidence; broader Wikidata classes are review flags, not standalone settlement proof.
- No restricted, non-commercial, or unresolved-rights source is included in the production export.

