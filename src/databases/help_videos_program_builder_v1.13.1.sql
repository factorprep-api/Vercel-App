-- ============================================================
-- help_videos_program_builder_v1.13.1.sql
-- v1.13.1: Program Builder help video — points the 'Program
-- Builder' row at the new help video.
--
-- Run ONCE in the Supabase SQL Editor (test + prod). Idempotent —
-- safe to re-run at any time.
--
-- This is an UPSERT (latest URL wins), same pattern as
-- help_videos_hubs_v1.10.3.sql, because the row may already exist
-- with the old URL (prod) or be missing entirely (fresh DBs) —
-- both cases resolve to the new URL after this runs.
--
-- The unique index is (re)created here so this file also works
-- standalone on fresh installs that never ran the earlier seeds.
--
-- ONLY the 'Program Builder' row is touched — every other page's
-- help video URL is unchanged.
-- ============================================================

-- ---------- DEDUPE + UNIQUE INDEX ----------
delete from public.help_videos a
using public.help_videos b
where a.page_name = b.page_name
  and a.ctid < b.ctid;

create unique index if not exists help_videos_page_name_key
  on public.help_videos (page_name);

-- ---------- SELECT POLICY (safety net) ----------
-- The app reads this table with the anon/authenticated key, so every row
-- must be readable by everyone. Drop-and-recreate makes this idempotent —
-- it's a no-op if policies.sql already applied the identical policy.
drop policy if exists hv_select on public.help_videos;
create policy hv_select on public.help_videos for select using (true);

-- ---------- UPSERT: NEW PROGRAM BUILDER VIDEO ----------
insert into public.help_videos (page_name, video_url) values
  ('Program Builder', 'https://factorprep-videos.b-cdn.net/Program%20Builder%20Help%20Video.mp4')
on conflict (page_name) do update
  set video_url = excluded.video_url;

-- ---------- VERIFY ----------
select page_name, video_url from public.help_videos order by page_name;
