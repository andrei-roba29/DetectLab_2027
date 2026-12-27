-- Run after loading. The first query reconciles every table to this run.
WITH expected(table_name, expected_count) AS (
  VALUES
  ('public.archaeological_sources', 25::bigint),
  ('archaeology.import_runs', 1::bigint),
  ('archaeology.source_records', 76937::bigint),
  ('archaeology.staging_settlements', 29840::bigint),
  ('archaeology.staging_names', 50930::bigint),
  ('archaeology.staging_periods', 21071::bigint),
  ('archaeology.staging_geometries', 40691::bigint),
  ('archaeology.staging_changes', 691::bigint),
  ('public.archaeological_settlements', 27206::bigint),
  ('public.settlement_names', 47245::bigint),
  ('public.settlement_periods', 20950::bigint),
  ('public.settlement_geometries', 40561::bigint),
  ('public.settlement_change_log', 570::bigint),
  ('public.settlement_source_records', 41475::bigint),
  ('archaeology.quality_issues', 28624::bigint),
  ('archaeology.dedup_candidates', 2471::bigint)
), actual(table_name, actual_count) AS (
SELECT 'public.archaeological_sources' AS table_name, count(*) AS actual_count FROM public.archaeological_sources
UNION ALL
SELECT 'archaeology.import_runs' AS table_name, count(*) AS actual_count FROM archaeology.import_runs
UNION ALL
SELECT 'archaeology.source_records' AS table_name, count(*) AS actual_count FROM archaeology.source_records
UNION ALL
SELECT 'archaeology.staging_settlements' AS table_name, count(*) AS actual_count FROM archaeology.staging_settlements
UNION ALL
SELECT 'archaeology.staging_names' AS table_name, count(*) AS actual_count FROM archaeology.staging_names
UNION ALL
SELECT 'archaeology.staging_periods' AS table_name, count(*) AS actual_count FROM archaeology.staging_periods
UNION ALL
SELECT 'archaeology.staging_geometries' AS table_name, count(*) AS actual_count FROM archaeology.staging_geometries
UNION ALL
SELECT 'archaeology.staging_changes' AS table_name, count(*) AS actual_count FROM archaeology.staging_changes
UNION ALL
SELECT 'public.archaeological_settlements' AS table_name, count(*) AS actual_count FROM public.archaeological_settlements
UNION ALL
SELECT 'public.settlement_names' AS table_name, count(*) AS actual_count FROM public.settlement_names
UNION ALL
SELECT 'public.settlement_periods' AS table_name, count(*) AS actual_count FROM public.settlement_periods
UNION ALL
SELECT 'public.settlement_geometries' AS table_name, count(*) AS actual_count FROM public.settlement_geometries
UNION ALL
SELECT 'public.settlement_change_log' AS table_name, count(*) AS actual_count FROM public.settlement_change_log
UNION ALL
SELECT 'public.settlement_source_records' AS table_name, count(*) AS actual_count FROM public.settlement_source_records
UNION ALL
SELECT 'archaeology.quality_issues' AS table_name, count(*) AS actual_count FROM archaeology.quality_issues
UNION ALL
SELECT 'archaeology.dedup_candidates' AS table_name, count(*) AS actual_count FROM archaeology.dedup_candidates
)
SELECT e.table_name, e.expected_count, a.actual_count,
       (e.expected_count = a.actual_count) AS matches
FROM expected e JOIN actual a USING (table_name)
ORDER BY e.table_name;

SELECT count(*) AS invalid_geometries
FROM public.settlement_geometries WHERE NOT public.ST_IsValid(geom);
SELECT count(*) AS wrong_srid
FROM public.settlement_geometries WHERE public.ST_SRID(geom) <> 4326;

SELECT 'public.settlement_names' AS table_name, count(*) AS orphan_rows
FROM public.settlement_names n
LEFT JOIN public.archaeological_settlements s USING (canonical_id)
WHERE s.canonical_id IS NULL
UNION ALL
SELECT 'public.settlement_periods', count(*)
FROM public.settlement_periods p
LEFT JOIN public.archaeological_settlements s USING (canonical_id)
WHERE s.canonical_id IS NULL
UNION ALL
SELECT 'public.settlement_geometries', count(*)
FROM public.settlement_geometries g
LEFT JOIN public.archaeological_settlements s USING (canonical_id)
WHERE s.canonical_id IS NULL
UNION ALL
SELECT 'public.settlement_change_log', count(*)
FROM public.settlement_change_log c
LEFT JOIN public.archaeological_settlements s USING (canonical_id)
WHERE s.canonical_id IS NULL
UNION ALL
SELECT 'public.settlement_source_records', count(*)
FROM public.settlement_source_records r
LEFT JOIN public.archaeological_settlements s USING (canonical_id)
WHERE s.canonical_id IS NULL;

SELECT schemaname, tablename, rowsecurity
FROM pg_tables
WHERE schemaname IN ('public', 'archaeology')
  AND tablename IN (
    'archaeological_sources', 'archaeological_settlements', 'settlement_names',
    'settlement_periods', 'settlement_geometries', 'settlement_change_log',
    'settlement_source_records', 'source_records', 'staging_settlements',
    'staging_names', 'staging_periods', 'staging_geometries', 'staging_changes',
    'quality_issues', 'dedup_candidates', 'import_runs', 'review_mappings'
  )
ORDER BY schemaname, tablename;
