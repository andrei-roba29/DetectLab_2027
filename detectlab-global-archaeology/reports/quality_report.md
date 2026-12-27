# Quality review report

Quality issues are separated by completeness, accuracy, consistency, temporal, provenance, and validity dimensions. They do not represent a single confidence score.

| Code | Count | Example entity | Example message |
|---|---:|---|---|
| missing_chronology | 14252 | pleiades_gis:481845 | No occupation, existence, attestation, or dissolution chronology is available. |
| mixed_source_types | 6461 | pleiades_gis:275382665 | Source entity has multiple type labels; settlement eligibility comes from an explicit eligible row. |
| missing_geometry | 2532 | devill_metadata:199374 | No valid WGS84 geometry is available; entity remains in staging. |
| ambiguous_source_class | 1416 | ghost_towns_wikidata:Q37825044 | Source classes include a non-settlement or ambiguous context; review before publication. |
| rough_representative_location | 988 | pleiades_gis:543731 | Representative location is marked rough and may be a bounding-box centroid. |
| missing_representative_coordinate | 749 | pleiades_gis:543620 | No representative coordinate is supplied; actual locations may still be present. |
| uncertain_title | 711 | pleiades_gis:50308 | Pleiades title contains a question mark. |
| missing_name | 403 | ghost_towns_wikidata:Q139433824 | No source name is available for this settlement entity. |
| unlocated_place | 299 | pleiades_gis:554178 | Pleiades place is explicitly typed unlocated; held out of production. |
| location_association_uncertain | 175 | pleiades_gis:462399 | Location association certainty is less-certain. |
| wikidata_year_convention_unverified | 175 | ghost_towns_wikidata:Q5699 | Ghost study extracts a Wikidata dissolution year without documenting year-zero semantics; source integer retained, normalized year left null. |
| working_title | 163 | devill_metadata:203516 | DeVill name has an asterisk denoting an archaeologically identified working title. |
| rough_location | 151 | pleiades_gis:310312 | Pleiades location precision is rough. |
| duplicate_site_period_label | 49 | south_levant_habitation:4302 | Multiple rows share a SiteID and Period label; rows are retained and flagged. |
| invalid_end_year | 40 | cyprus_settlements:CY320 | Could not normalize end_year; original value retained. |
| invalid_start_year | 40 | cyprus_settlements:CY797 | Could not normalize start_year; original value retained. |
| missing_source_reference | 6 | cyprus_settlements:CY100 | No source publication is supplied for this settlement. |
| invalid_coordinate | 5 | south_levant_habitation:1255 | point coordinates must be numeric |
| missing_coordinate | 5 | south_levant_habitation:1255 | Phase row has no latitude/longitude. |
| unknown_location_quality | 4 | cyprus_settlements:CY107 | Cyprus LocQual is blank. |
