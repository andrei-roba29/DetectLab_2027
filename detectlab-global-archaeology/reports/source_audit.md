# Source and licence audit

The registry is the controlling list of ingested and held sources. A repository CC0 label is not treated as sufficient when upstream terms conflict.

| Source | Status | Ingested | License / terms | Reason / next action |
|---|---|---|---|---|
| cyprus_settlements | ingested | yes | CC BY 4.0 | Use Long_Cord/Lat_Cord (WGS84). The archive lacks the .shp member despite shapefile sidecars; no shapefile geometry is claimed. Only Type=settlement is eligible; other types are excluded. |
| south_levant_habitation | ingested_commit_pinned | yes | CC BY 4.0 | The commit-pinned CSV is identical to the earlier main CSV. Only Settlement and Fortified Settlement phases are eligible. Building and Cave rows are excluded; mixed-type site IDs remain candidates when a settlement phase exists. |
| pleiades_gis | ingested_selected_csv_snapshot | yes | CC BY 3.0 | Only explicit settlement and fortified-settlement place types are candidates. Representative points are approximate, especially when location_precision=rough. year_after_which/year_before_which are terminus bounds, not occupation phases. Full JSON dump was not downloaded; three JSON samples are audit inputs only. Registered time-period, language/script, connection, and repository-documentation files are hashed for provenance but are not used to infer chronology or relationships. |
| ghost_towns_wikidata | ingested_field_limited | yes | CC0 1.0 for Wikidata structured facts; CC BY 4.0 for Hotham's original classifications/analysis | src=2 is the study's ancient layer and src=0 its ghost-town layer; this distinction is Hotham's CC BY 4.0 analysis. Eligibility requires an explicit settlement/city/town/village or ghost-town class; generic archaeological-site, port, fort, and similar labels are review flags only and never sufficient alone. reason/conf/rule/wiki/desc are not copied into normalized production records. Hull and Wikipedia layers are separate excluded sources. |
| devill_metadata | ingested_metadata_only | yes | CC BY 4.0 | Only class=place and explicit settlement/farmstead/town/village types or an explicit Place > Settlement hierarchy are candidates (including geometry-missing Estate rows in staging). OpenAtlas begin_from/begin_to/end_from/end_to are windows, not exact dates. Referenced digital objects retain separate terms and are not imported. |
| ghost_towns_hull | excluded_noncommercial_and_sharealike | no | CC BY-NC-SA 4.0 | england_dmv.csv and points-hull.json are not ingested into the commercial-production pipeline. |
| ghost_towns_wikipedia | excluded_sharealike_and_mixed_provenance | no | CC BY-SA 4.0 | Wikipedia list entries, hand-placed points, copied text, and reasons are not ingested. The Wikidata-only layer is handled separately. |
| devill_linked_objects | excluded_separate_terms | no | original_object_terms | Metadata CC BY 4.0 does not relicense referenced photographs, sketches, files, or 3D objects. |
| jasosr_tokyo | excluded_upstream_rights_conflict | no | repository_label_CC0_but_official_Tokyo_terms_prohibit_unauthorized_copying_reuse | Selected files remain audit artifacts only. No Tokyo/JASOSR records are uploaded or exported. |
| limeslimits | on_hold_upstream_derivation_terms | no | repository_label_CC0_with_ARCHIS_DANS_derivations_under_review | No production ingestion until upstream derivative terms are verified. |
| luwian_site_atlas | pending_download_and_record_audit | no | CC BY 4.0 | Metadata lists sites.csv/sites.json and category/period mappings under CC BY 4.0. Direct sandbox download failed TLS; fetched previews are not treated as a complete raw dataset. No records ingested. |
| pleiades_full_json | pending_not_downloaded | no | CC BY 3.0 | The full dump is large and was not retrieved. Three local place JSON samples are not a substitute for full chronology enrichment. |
| open_arch_csean | excluded_not_settlement_records | no | CC BY 4.0 and GPL-3.0-or-later repository components | Catalogue/application metadata, not a settlement gazetteer; no records ingested. |
| whg | on_hold_dataset_level_terms | no | varies_by_dataset | Each public dataset has its own terms and API restrictions; no WHG records ingested. |
| ariadne | on_hold_scope_and_terms | no | not_verified_for_this_use | Broad archaeological catalogue discovery only; no settlement counts or records ingested. |
| darmc | excluded_restricted_or_unverified_commercial_terms | no | not_verified_for_commercial_reuse | No commercial DARMC settlement license was verified; restricted material remains separate. |
| ancient_nerds | excluded_mixed_terms_and_scraping_restrictions | no | mixed_source_licenses | Mixed source licenses and prohibition on large scraping/competing services; no ingestion. |
| geonames | discovery_only_not_ingested | no | CC BY 4.0 | Modern geographical reference discovery only; not treated as archaeological settlement evidence. |
| sahris | on_hold_mixed_record_types_and_export | no | mixed_and_not_verified_for_this_export | Export batch 458091 was initiated but no CSV was obtained; mixed building, burial, settlement, archaeological, and natural records require review. |
| romanian_ran | on_hold_terms_and_export | no | not_verified | Candidate national register only; no records ingested. |
| poland_dane | on_hold_terms_and_schema | no | not_verified | Candidate-only discovery; API requests returned HTTP 500 and no dataset was ingested. |
| greek_archaeological_cadastre | on_hold_terms_and_access | no | not_verified | Candidate-only discovery; no records ingested. |
| nz_archsite | on_hold_terms_and_access | no | not_verified | Candidate-only discovery; no records ingested. |
| openstreetmap_cyprus_pilot | excluded_no_matching_features_and_odbl_review | no | ODbL 1.0 | Overpass queries for historic=archaeological_site plus site=settlement, archaeology=settlement, and historic=settlement returned no matching settlement features in the Cyprus test bbox. No OSM features ingested; ODbL/share-alike review remains necessary before future use. |
| atlas_anatolia | on_hold_incomplete_export | no | not_verified | Country-filtered GeoJSON queries returned small counts (PE=14, AU=4, ZA=1, NZ=0); unfiltered exports returned HTTP 500. No dataset ingested. |

## Required attribution

See `data/processed/attribution.json` (generated local artifact) and `exports/attribution.txt` for the exact notices attached to an export. Raw license texts remain in the local raw acquisition directory.

## Held work

Luwian Zenodo metadata is CC BY 4.0 but the complete raw files were not downloaded. WHG dataset-level terms, LimesLimits upstream derivations, national registers, and full Pleiades JSON chronology remain pending. Tokyo/JASOSR is excluded because official Tokyo terms conflict with the repository label.
