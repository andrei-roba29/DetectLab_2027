# Acquisition provenance audit

Manifest entries: **46**  
Verified local files: **42**  
Registered inputs checked: **26**  
Required inputs missing: **0**  
Optional audit files missing: **4**

All required ETL inputs were hashed locally.
 Raw files were not modified and no network request was made by this audit.

Extracted inputs and the three Pleiades JSON samples have null retrieval timestamps when no separate download time was recorded. Their exact local paths and SHA-256 hashes are in `data/raw/download_manifest.json`; the ETL's `data/processed/source_inventory.json` is the authoritative per-run input inventory.

## Optional audit files unavailable

These are not registered ETL inputs and do not block the run:

- data/raw/pleiades_json_samples/579885.json
- data/raw/pleiades_json_samples/999180093.json
- data/raw/pleiades_json_samples/999273476.json
- pleiades_gis_main/github_tree_main.json
