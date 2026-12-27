-- APM TRAIN wide search: used only when fewer than 10 settlements lie within 50 km.
-- Apply manually after 016 and 020. Returns the nearest 600 within 200 km; the app
-- picks the nearest 30 that match the chosen period.
CREATE OR REPLACE FUNCTION public.apm_global_settlements_nearest(
  p_lat double precision, p_lon double precision
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  result jsonb; center geometry; radius_m double precision; dlat double precision; dlon double precision;
  box geometry; periods_sql text := $q$ '[]'::jsonb $q$; lim constant integer := 600;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT FROM public.profiles p WHERE p.id=auth.uid() AND p.plan='premium' AND p.premium_expires_at>now()
  ) THEN RAISE EXCEPTION 'premium_required' USING ERRCODE='42501'; END IF;
  IF p_lat IS NULL OR p_lon IS NULL OR NOT (p_lat BETWEEN -90 AND 90) OR NOT (p_lon BETWEEN -180 AND 180)
     THEN
    RAISE EXCEPTION 'invalid_coordinates_or_radius' USING ERRCODE='22023';
  END IF;
  radius_m := 200000;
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

CREATE OR REPLACE FUNCTION public.apm_ran_settlements_nearest(
 p_lat double precision,p_lon double precision, p_include_empty_coord boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,extensions,pg_temp SET statement_timeout='15s' AS $$
DECLARE result jsonb; center geography; radius_m double precision; lim constant integer:=600;
BEGIN
 -- Same authoritative rule as _dlIsPremium(): signed-in profile, plan=premium,
 -- unexpired premium_expires_at. No JWT user_metadata or browser-local entitlement.
 IF auth.uid() IS NULL OR NOT EXISTS (
  SELECT FROM public.profiles p WHERE p.id=auth.uid() AND p.plan='premium' AND p.premium_expires_at>now()
 ) THEN RAISE EXCEPTION 'premium_required' USING ERRCODE='42501'; END IF;
 IF p_lat IS NULL OR p_lon IS NULL OR NOT (p_lat BETWEEN -90 AND 90) OR NOT (p_lon BETWEEN -180 AND 180)
 OR p_lat::text IN ('NaN','Infinity','-Infinity') OR p_lon::text IN ('NaN','Infinity','-Infinity') THEN
  RAISE EXCEPTION 'invalid_coordinates_or_radius' USING ERRCODE='22023';
 END IF;
 center:=ST_SetSRID(ST_MakePoint(p_lon,p_lat),4326)::geography;
 radius_m:=200000;
 WITH area AS MATERIALIZED (
  SELECT object_id,geom,attributes,
   upper(btrim(COALESCE(attributes->>'COORD',''))) flag
  FROM public.archaeological_sites_a
  WHERE geom IS NOT NULL AND ST_SRID(geom)=4326 AND ST_DWithin(geom::geography,center,radius_m)
 ), eligible AS MATERIALIZED (
  SELECT object_id, ST_Y(geom) lat, ST_X(geom) lon,
   attributes->>'NUMESIT' name, attributes->>'SIRUTA' siruta, NULLIF(flag,'') coord_flag
  FROM area WHERE ST_GeometryType(geom)='ST_Point'
   AND (flag='DA' OR (COALESCE(p_include_empty_coord,false) AND flag=''))
  ORDER BY ST_Distance(geom::geography,center), object_id LIMIT lim+1
 ), limited AS (SELECT * FROM eligible LIMIT lim)
 SELECT jsonb_build_object(
  'rows',COALESCE((SELECT jsonb_agg(to_jsonb(r)) FROM limited r),'[]'::jsonb),
  'truncated',(SELECT count(*)>lim FROM eligible),
  'total_in_area',(SELECT count(*) FROM area),
  'excluded_approximate',(SELECT count(*) FROM area WHERE ST_GeometryType(geom)='ST_Point' AND flag='NU'),
  'excluded_unknown_coord',(SELECT count(*) FROM area WHERE ST_GeometryType(geom)='ST_Point' AND flag='' AND NOT COALESCE(p_include_empty_coord,false)),
  'excluded_geometry',(SELECT count(*) FROM area WHERE ST_GeometryType(geom)<>'ST_Point')
 ) INTO result;
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.apm_global_settlements_nearest(double precision,double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apm_global_settlements_nearest(double precision,double precision) TO authenticated;

REVOKE ALL ON FUNCTION public.apm_ran_settlements_nearest(double precision,double precision,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apm_ran_settlements_nearest(double precision,double precision,boolean) TO authenticated;
