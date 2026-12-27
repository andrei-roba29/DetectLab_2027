CREATE SCHEMA IF NOT EXISTS archaeology;

CREATE TABLE IF NOT EXISTS public.archaeological_sources (
  id text PRIMARY KEY,
  label text NOT NULL,
  status text NOT NULL,
  ingested boolean NOT NULL,
  license text NOT NULL,
  license_status text NOT NULL,
  commercial_use boolean,
  attribution_required boolean,
  share_alike boolean,
  attribution text,
  source_url text,
  version text,
  commit_sha text,
  doi text,
  raw_files jsonb NOT NULL,
  field_allowlist jsonb,
  excluded_fields jsonb,
  notes text,
  file_inventory jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS archaeology.source_records (
  record_id uuid PRIMARY KEY,
  source_id text NOT NULL,
  source_file text NOT NULL,
  source_file_sha256 text NOT NULL,
  source_row_number integer NOT NULL,
  record_key text NOT NULL,
  source_row_sha256 text NOT NULL,
  entity_key text NOT NULL,
  source_entity_id text NOT NULL,
  canonical_id uuid,
  record_status text NOT NULL,
  rejection_reasons jsonb NOT NULL,
  production_status text NOT NULL,
  payload jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS archaeology.staging_settlements (
  canonical_id uuid PRIMARY KEY,
  canonical_group text NOT NULL,
  entity_keys jsonb NOT NULL,
  source_ids jsonb NOT NULL,
  source_entity_count integer NOT NULL,
  display_name text,
  settlement_types jsonb NOT NULL,
  attributes jsonb NOT NULL,
  review_reasons jsonb NOT NULL,
  blocking_reasons jsonb NOT NULL,
  production_eligible boolean NOT NULL,
  review_status text NOT NULL,
  publication_status text NOT NULL,
  quality_profile jsonb NOT NULL,
  name_count integer NOT NULL DEFAULT 0,
  period_count integer NOT NULL DEFAULT 0,
  geometry_count integer NOT NULL DEFAULT 0,
  change_count integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS archaeology.staging_names (
  name_id uuid PRIMARY KEY,
  entity_key text NOT NULL,
  canonical_id uuid NOT NULL REFERENCES archaeology.staging_settlements(canonical_id),
  source_record_id uuid,
  provenance jsonb NOT NULL,
  related_record_key text,
  source_name_id text,
  name_text text,
  name_type text,
  language text,
  attested_form text,
  romanized_forms jsonb NOT NULL,
  association_certainty text,
  transcription_accuracy text,
  transcription_completeness text,
  valid_after_year integer,
  valid_before_year integer,
  valid_after_bound text,
  valid_before_bound text,
  valid_after_original text,
  valid_before_original text,
  valid_after_year_system text,
  valid_before_year_system text,
  name_is_working_title boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS archaeology.staging_periods (
  period_id uuid PRIMARY KEY,
  entity_key text NOT NULL,
  canonical_id uuid NOT NULL REFERENCES archaeology.staging_settlements(canonical_id),
  source_record_id uuid,
  provenance jsonb NOT NULL,
  source_period_id text,
  period_label text,
  period_type text NOT NULL,
  start_year integer,
  end_year integer,
  start_year_upper integer,
  end_year_lower integer,
  start_bound text,
  end_bound text,
  date_semantics text NOT NULL,
  chronology_confidence text NOT NULL,
  date_qualifiers jsonb NOT NULL,
  start_original text,
  end_original text,
  start_upper_original text,
  end_lower_original text,
  start_year_system text,
  end_year_system text,
  attributes jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS archaeology.staging_geometries (
  geometry_id uuid PRIMARY KEY,
  entity_key text NOT NULL,
  canonical_id uuid NOT NULL REFERENCES archaeology.staging_settlements(canonical_id),
  source_record_id uuid,
  provenance jsonb NOT NULL,
  source_record_ids jsonb NOT NULL,
  source_location_id text,
  geometry_type text NOT NULL,
  wkt text NOT NULL,
  geometry_hash text NOT NULL,
  crs text NOT NULL DEFAULT 'EPSG:4326',
  geometry_role text NOT NULL,
  geometry_quality text,
  location_precision text,
  accuracy_radius_m double precision,
  association_certainty text,
  is_representative boolean NOT NULL DEFAULT false,
  valid_after_year integer,
  valid_before_year integer,
  valid_after_bound text,
  valid_before_bound text,
  valid_after_original text,
  valid_before_original text,
  valid_after_year_system text,
  valid_before_year_system text,
  geometry_warnings jsonb NOT NULL,
  attributes jsonb NOT NULL,
  geom public.geometry(Geometry,4326) NOT NULL
);

CREATE TABLE IF NOT EXISTS archaeology.staging_changes (
  change_id uuid PRIMARY KEY,
  entity_key text NOT NULL,
  canonical_id uuid NOT NULL REFERENCES archaeology.staging_settlements(canonical_id),
  source_record_id uuid,
  provenance jsonb NOT NULL,
  event_type text NOT NULL,
  event_year integer,
  event_start_year integer,
  event_end_year integer,
  event_start_year_upper integer,
  event_end_year_lower integer,
  event_bound text,
  event_year_source integer,
  event_year_system text,
  event_original text,
  details jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS archaeology.quality_issues (
  issue_id uuid PRIMARY KEY,
  entity_key text NOT NULL,
  source_id text NOT NULL,
  source_entity_id text NOT NULL,
  canonical_id uuid,
  source_record_id uuid,
  dimension text NOT NULL,
  code text NOT NULL,
  severity text NOT NULL,
  message text NOT NULL,
  raw_value jsonb
);

CREATE TABLE IF NOT EXISTS archaeology.dedup_candidates (
  candidate_id uuid PRIMARY KEY,
  entity_a_key text NOT NULL,
  entity_b_key text NOT NULL,
  canonical_id_a uuid NOT NULL,
  canonical_id_b uuid NOT NULL,
  source_id_a text NOT NULL,
  source_id_b text NOT NULL,
  method text NOT NULL,
  name_similarity double precision NOT NULL,
  distance_km double precision,
  chronology_overlap boolean,
  score_for_review_only double precision NOT NULL,
  status text NOT NULL,
  auto_merged boolean NOT NULL DEFAULT false,
  review_note text NOT NULL
);

CREATE TABLE IF NOT EXISTS archaeology.import_runs (
  run_id uuid PRIMARY KEY,
  started_at timestamptz NOT NULL,
  completed_at timestamptz NOT NULL,
  ok boolean NOT NULL,
  summary jsonb NOT NULL,
  input_inventory_sha256 text NOT NULL,
  registry_sha256 text NOT NULL,
  code_sha256 text NOT NULL
);

CREATE TABLE IF NOT EXISTS archaeology.review_mappings (
  entity_key text PRIMARY KEY,
  canonical_id uuid NOT NULL,
  reviewed_by text,
  reviewed_at timestamptz,
  note text
);

CREATE TABLE IF NOT EXISTS public.archaeological_settlements (
  canonical_id uuid PRIMARY KEY,
  canonical_group text NOT NULL,
  entity_keys jsonb NOT NULL,
  source_ids jsonb NOT NULL,
  source_entity_count integer NOT NULL,
  display_name text,
  settlement_types jsonb NOT NULL,
  attributes jsonb NOT NULL,
  review_reasons jsonb NOT NULL,
  blocking_reasons jsonb NOT NULL,
  production_eligible boolean NOT NULL,
  review_status text NOT NULL,
  publication_status text NOT NULL,
  quality_profile jsonb NOT NULL,
  name_count integer NOT NULL DEFAULT 0,
  period_count integer NOT NULL DEFAULT 0,
  geometry_count integer NOT NULL DEFAULT 0,
  change_count integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.settlement_names (
  name_id uuid PRIMARY KEY,
  entity_key text NOT NULL,
  canonical_id uuid NOT NULL REFERENCES public.archaeological_settlements(canonical_id),
  source_record_id uuid,
  provenance jsonb NOT NULL,
  related_record_key text,
  source_name_id text,
  name_text text,
  name_type text,
  language text,
  attested_form text,
  romanized_forms jsonb NOT NULL,
  association_certainty text,
  transcription_accuracy text,
  transcription_completeness text,
  valid_after_year integer,
  valid_before_year integer,
  valid_after_bound text,
  valid_before_bound text,
  valid_after_original text,
  valid_before_original text,
  valid_after_year_system text,
  valid_before_year_system text,
  name_is_working_title boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS public.settlement_periods (
  period_id uuid PRIMARY KEY,
  entity_key text NOT NULL,
  canonical_id uuid NOT NULL REFERENCES public.archaeological_settlements(canonical_id),
  source_record_id uuid,
  provenance jsonb NOT NULL,
  source_period_id text,
  period_label text,
  period_type text NOT NULL,
  start_year integer,
  end_year integer,
  start_year_upper integer,
  end_year_lower integer,
  start_bound text,
  end_bound text,
  date_semantics text NOT NULL,
  chronology_confidence text NOT NULL,
  date_qualifiers jsonb NOT NULL,
  start_original text,
  end_original text,
  start_upper_original text,
  end_lower_original text,
  start_year_system text,
  end_year_system text,
  attributes jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS public.settlement_geometries (
  geometry_id uuid PRIMARY KEY,
  entity_key text NOT NULL,
  canonical_id uuid NOT NULL REFERENCES public.archaeological_settlements(canonical_id),
  source_record_id uuid,
  provenance jsonb NOT NULL,
  source_record_ids jsonb NOT NULL,
  source_location_id text,
  geometry_type text NOT NULL,
  wkt text NOT NULL,
  geometry_hash text NOT NULL,
  crs text NOT NULL DEFAULT 'EPSG:4326',
  geometry_role text NOT NULL,
  geometry_quality text,
  location_precision text,
  accuracy_radius_m double precision,
  association_certainty text,
  is_representative boolean NOT NULL DEFAULT false,
  valid_after_year integer,
  valid_before_year integer,
  valid_after_bound text,
  valid_before_bound text,
  valid_after_original text,
  valid_before_original text,
  valid_after_year_system text,
  valid_before_year_system text,
  geometry_warnings jsonb NOT NULL,
  attributes jsonb NOT NULL,
  geom public.geometry(Geometry,4326) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.settlement_change_log (
  change_id uuid PRIMARY KEY,
  entity_key text NOT NULL,
  canonical_id uuid NOT NULL REFERENCES public.archaeological_settlements(canonical_id),
  source_record_id uuid,
  provenance jsonb NOT NULL,
  event_type text NOT NULL,
  event_year integer,
  event_start_year integer,
  event_end_year integer,
  event_start_year_upper integer,
  event_end_year_lower integer,
  event_bound text,
  event_year_source integer,
  event_year_system text,
  event_original text,
  details jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS public.settlement_source_records (
  record_id uuid PRIMARY KEY,
  source_id text NOT NULL,
  source_file text NOT NULL,
  source_file_sha256 text NOT NULL,
  source_row_number integer NOT NULL,
  record_key text NOT NULL,
  source_row_sha256 text NOT NULL,
  entity_key text NOT NULL,
  source_entity_id text NOT NULL,
  canonical_id uuid REFERENCES public.archaeological_settlements(canonical_id),
  record_status text NOT NULL,
  rejection_reasons jsonb NOT NULL,
  production_status text NOT NULL,
  payload jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS archaeological_settlements_source_idx ON public.archaeological_settlements USING GIN (source_ids);

CREATE INDEX IF NOT EXISTS settlement_names_canonical_idx ON public.settlement_names (canonical_id);

CREATE INDEX IF NOT EXISTS settlement_periods_canonical_idx ON public.settlement_periods (canonical_id);

CREATE INDEX IF NOT EXISTS settlement_periods_years_idx ON public.settlement_periods (start_year, end_year);

CREATE INDEX IF NOT EXISTS settlement_geometries_canonical_idx ON public.settlement_geometries (canonical_id);

CREATE INDEX IF NOT EXISTS settlement_geometries_geom_idx ON public.settlement_geometries USING GIST (geom);

CREATE INDEX IF NOT EXISTS settlement_change_log_canonical_idx ON public.settlement_change_log (canonical_id);

CREATE INDEX IF NOT EXISTS settlement_source_records_entity_idx ON public.settlement_source_records (entity_key);

CREATE INDEX IF NOT EXISTS archaeology_source_records_entity_idx ON archaeology.source_records (entity_key);

CREATE INDEX IF NOT EXISTS archaeology_quality_entity_idx ON archaeology.quality_issues (entity_key);

CREATE INDEX IF NOT EXISTS archaeology_dedup_pair_idx ON archaeology.dedup_candidates (canonical_id_a, canonical_id_b);

COMMENT ON COLUMN public.settlement_periods.start_year IS 'Astronomical integer year: 0=1 BCE, -1=2 BCE, +1=AD 1. Original source values and year systems are retained in adjacent columns.';

COMMENT ON COLUMN public.settlement_periods.end_year IS 'Astronomical integer year; see start_year. Null means unknown, not year zero.';

COMMENT ON COLUMN public.settlement_geometries.geom IS 'WGS84 longitude/latitude geometry (SRID 4326). Representative and rough geometries retain explicit role/precision flags.';

COMMENT ON TABLE public.archaeological_settlements IS 'Geometry-bearing, settlement-only production candidates. Rows are pending review and unpublished; no public read policy is created.';

ALTER TABLE public.archaeological_sources ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.archaeological_sources FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.archaeological_sources TO service_role;

ALTER TABLE public.archaeological_settlements ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.archaeological_settlements FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.archaeological_settlements TO service_role;

ALTER TABLE public.settlement_names ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.settlement_names FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.settlement_names TO service_role;

ALTER TABLE public.settlement_periods ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.settlement_periods FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.settlement_periods TO service_role;

ALTER TABLE public.settlement_geometries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.settlement_geometries FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.settlement_geometries TO service_role;

ALTER TABLE public.settlement_change_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.settlement_change_log FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.settlement_change_log TO service_role;

ALTER TABLE public.settlement_source_records ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.settlement_source_records FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.settlement_source_records TO service_role;

REVOKE ALL ON SCHEMA archaeology FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA archaeology TO service_role;

REVOKE ALL ON ALL TABLES IN SCHEMA archaeology FROM PUBLIC, anon, authenticated;

GRANT ALL ON ALL TABLES IN SCHEMA archaeology TO service_role;

ALTER TABLE archaeology.source_records ENABLE ROW LEVEL SECURITY;

ALTER TABLE archaeology.staging_settlements ENABLE ROW LEVEL SECURITY;

ALTER TABLE archaeology.staging_names ENABLE ROW LEVEL SECURITY;

ALTER TABLE archaeology.staging_periods ENABLE ROW LEVEL SECURITY;

ALTER TABLE archaeology.staging_geometries ENABLE ROW LEVEL SECURITY;

ALTER TABLE archaeology.staging_changes ENABLE ROW LEVEL SECURITY;

ALTER TABLE archaeology.quality_issues ENABLE ROW LEVEL SECURITY;

ALTER TABLE archaeology.dedup_candidates ENABLE ROW LEVEL SECURITY;

ALTER TABLE archaeology.import_runs ENABLE ROW LEVEL SECURITY;

ALTER TABLE archaeology.review_mappings ENABLE ROW LEVEL SECURITY;

-- Intentionally no INSERT/SELECT/UPDATE/DELETE policies for anon or authenticated.
