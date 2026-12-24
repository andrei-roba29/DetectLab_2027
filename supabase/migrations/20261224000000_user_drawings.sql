-- ══════════════════════════════════════════════════════════════════════════
-- Per-user saved drawings (the Drawing tool)
-- ══════════════════════════════════════════════════════════════════════════
--
-- The Drawing tool — opened from the pin button's window on the 2D map or
-- from the terrain sheet's Drawing fold — already keeps its layers and
-- features in the browser between visits. This table is the signed-in
-- user's own copy, so the points, lines and polygons drawn follow the
-- account between devices.
--
-- One row per user: the drawing engine's snapshot (layers + GeoJSON
-- features + panel switches) as jsonb, last-write-wins by updated_at.
-- Linked layers (fetched from a URL) are never stored — the client
-- excludes them from the snapshot, mirroring the local store.
--
-- Private: unlike user_last_locations, a drawings row is visible only to
-- its owner.
--
-- Idempotent: safe to re-run.

create table if not exists public.user_drawings (
    user_id     uuid primary key references auth.users(id) on delete cascade,
    drawings    jsonb not null default '{}'::jsonb,
    updated_at  timestamptz not null default now()
);

alter table public.user_drawings enable row level security;

grant select, insert, update on public.user_drawings to authenticated;

drop policy if exists "Users read own drawings" on public.user_drawings;
create policy "Users read own drawings"
    on public.user_drawings for select to authenticated
    using (auth.uid() = user_id);

drop policy if exists "Users insert own drawings" on public.user_drawings;
create policy "Users insert own drawings"
    on public.user_drawings for insert to authenticated
    with check (auth.uid() = user_id);

drop policy if exists "Users update own drawings" on public.user_drawings;
create policy "Users update own drawings"
    on public.user_drawings for update to authenticated
    using (auth.uid() = user_id) with check (auth.uid() = user_id);
