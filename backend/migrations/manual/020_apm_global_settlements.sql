-- APM TRAIN: settlements from detectlab_global.
-- Apply manually. The schema stays private: clients only reach it through this
-- premium-gated function, which returns at most 5,000 points within 50 km.
-- Rows are used while review_status='pending' (the whole import is pending);
-- rejected and blocked rows are left out.
CREATE OR REPLACE FUNCTION public.apm_global_settlements_within(
  p_lat double precision, p_lon double precision, p_radius_km double precision DEFAULT 50
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  result jsonb; center geometry; radius_m double precision; dlat double precision; dlon double precision;
  box geometry; periods_sql text := $q$ '[]'::jsonb $q$; lim constant integer := 5000;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT FROM public.profiles p WHERE p.id=auth.uid() AND p.plan='premium' AND p.premium_expires_at>now()
  ) THEN RAISE EXCEPTION 'premium_required' USING ERRCODE='42501'; END IF;
  IF p_lat IS NULL OR p_lon IS NULL OR NOT (p_lat BETWEEN -90 AND 90) OR NOT (p_lon BETWEEN -180 AND 180)
     OR COALESCE(p_radius_km,50)::text IN ('NaN','Infinity','-Infinity') THEN
    RAISE EXCEPTION 'invalid_coordinates_or_radius' USING ERRCODE='22023';
  END IF;
  radius_m := LEAST(50, GREATEST(0, COALESCE(p_radius_km,50))) * 1000;
  center := ST_SetSRID(ST_MakePoint(p_lon,p_lat),4326);
  -- Degree box so the GiST index on geom is used; the exact test is geodesic.
  dlat := radius_m / 110000.0;
  dlon := LEAST(360, dlat / GREATEST(0.01, cos(radians(LEAST(89.0, abs(p_lat) + dlat)))));
  box := ST_MakeEnvelope(p_lon-dlon, p_lat-dlat, p_lon+dlon, p_lat+dlat, 4326);

  -- The periods table is created by the bulk importer; work without it too.
  IF to_regclass('detectlab_global.staging_periods') IS NOT NULL THEN
    periods_sql := $q$ COALESCE((SELECT jsonb_agg(DISTINCT jsonb_build_object(
        'label', COALESCE(NULLIF(pr.period_label,''),'undated'), 'start', pr.start_year, 'end', pr.end_year))
      FROM detectlab_global.staging_periods pr
      WHERE pr.canonical_id = l.canonical_id AND pr.period_type <> 'dissolution_or_abandonment'), '[]'::jsonb) $q$;
  END IF;

  EXECUTE format($f$
    WITH near AS MATERIALIZED (
      SELECT g.canonical_id, g.geometry_id, g.geom, g.is_representative,
             lower(COALESCE(g.location_precision,'')) loc_precision,
             ST_GeometryType(g.geom)='ST_Point'
               AND lower(COALESCE(g.location_precision,'')) NOT LIKE '%%rough%%'
               AND lower(COALESCE(g.geometry_quality,'')) NOT LIKE '%%rough%%' AS usable
      FROM detectlab_global.settlement_geometries g
      JOIN detectlab_global.source_settlements s ON s.canonical_id = g.canonical_id
      WHERE (g.geom && $1 OR g.geom && ST_Translate($1,360,0) OR g.geom && ST_Translate($1,-360,0))
        AND ST_DWithin(g.geom::geography, $2::geography, $3)
        AND s.production_eligible AND s.review_status <> 'rejected'
        AND s.blocking_reasons = '[]'::jsonb
    ), eligible AS MATERIALIZED (
      SELECT DISTINCT ON (canonical_id) canonical_id, geom, loc_precision, is_representative
      FROM near WHERE usable
      ORDER BY canonical_id, (loc_precision='precise') DESC, is_representative, geometry_id
    ), limited AS (
      SELECT * FROM eligible ORDER BY ST_Distance(geom, $2), canonical_id LIMIT $4
    )
    SELECT jsonb_build_object(
      'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', l.canonical_id, 'name', s.display_name, 'lat', ST_Y(l.geom), 'lon', ST_X(l.geom),
          'types', s.settlement_types, 'sources', s.source_ids,
          'precision', NULLIF(l.loc_precision,''), 'representative', l.is_representative,
          'periods', %s))
        FROM limited l JOIN detectlab_global.source_settlements s ON s.canonical_id=l.canonical_id), '[]'::jsonb),
      'truncated', (SELECT count(*) FROM eligible) > $4,
      'total_in_area', (SELECT count(DISTINCT canonical_id) FROM near),
      'excluded_location', (SELECT count(DISTINCT canonical_id) FROM near) - (SELECT count(*) FROM eligible)
    ) $f$, periods_sql)
  INTO result USING box, center, radius_m, lim;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.apm_global_settlements_within(double precision,double precision,double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apm_global_settlements_within(double precision,double precision,double precision) TO authenticated;
