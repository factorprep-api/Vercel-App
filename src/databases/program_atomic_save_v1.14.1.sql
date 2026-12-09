-- v1.14.1: atomic program saves.
-- save_program_atomic inserts a program and its program_exercises in ONE
-- transaction; update_program_atomic updates metadata and replaces all
-- program_exercises in ONE transaction. Previously the client did these as
-- separate requests, so a failure in between left an orphaned empty program
-- (new save) or a program with all exercises wiped (edit save).
--
-- Run in the Supabase SQL Editor. The app detects whether these functions
-- exist and falls back to the legacy client-side path if not.
--
-- SECURITY DEFINER is required so one round-trip can write both tables;
-- RLS is bypassed, so ownership is enforced explicitly inside (mirroring
-- the prg_write policy).
--
-- p_exercises: jsonb array of objects:
--   { exercise_id uuid, sort_order int, sets int|null, reps text,
--     intensity_pct int|null, tempo text, rest text, phase text, advanced jsonb }

create or replace function public.save_program_atomic(
  p_name text,
  p_category text,
  p_privacy text,
  p_notes text,
  p_media_url text,
  p_exercises jsonb
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_program_id uuid;
  v_ex jsonb;
begin
  if v_user is null then
    raise exception 'Not authenticated';
  end if;

  insert into public.programs (name, category, privacy, notes, media_url, owner_user_id)
  values (p_name, p_category, coalesce(nullif(lower(p_privacy), ''), 'public'), p_notes, p_media_url, v_user)
  returning id into v_program_id;

  for v_ex in select * from jsonb_array_elements(p_exercises)
  loop
    insert into public.program_exercises (
      program_id, exercise_id, sort_order, sets, reps, intensity_pct,
      tempo, rest, phase, advanced, notes
    ) values (
      v_program_id,
      (v_ex->>'exercise_id')::uuid,
      coalesce(nullif(v_ex->>'sort_order', '')::int, 0),
      nullif(v_ex->>'sets', '')::int,
      coalesce(v_ex->>'reps', ''),
      nullif(v_ex->>'intensity_pct', '')::int,
      coalesce(v_ex->>'tempo', ''),
      coalesce(v_ex->>'rest', ''),
      coalesce(nullif(v_ex->>'phase', ''), 'Work Block'),
      coalesce(v_ex->'advanced', '{}'::jsonb),
      ''
    );
  end loop;

  return v_program_id;
end;
$$;

create or replace function public.update_program_atomic(
  p_program_id uuid,
  p_name text,
  p_category text,
  p_privacy text,
  p_notes text,
  p_media_url text,
  p_exercises jsonb
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_ex jsonb;
begin
  if v_user is null then
    raise exception 'Not authenticated';
  end if;

  -- Ownership check mirrors the prg_write RLS policy (bypassed by SECURITY DEFINER).
  if not exists (
    select 1 from public.programs
    where id = p_program_id and owner_user_id = v_user
  ) then
    raise exception 'Program not found or not owned by you';
  end if;

  update public.programs
  set name = p_name,
      category = p_category,
      privacy = coalesce(nullif(lower(p_privacy), ''), 'public'),
      notes = p_notes,
      media_url = p_media_url
  where id = p_program_id;

  delete from public.program_exercises where program_id = p_program_id;

  for v_ex in select * from jsonb_array_elements(p_exercises)
  loop
    insert into public.program_exercises (
      program_id, exercise_id, sort_order, sets, reps, intensity_pct,
      tempo, rest, phase, advanced, notes
    ) values (
      p_program_id,
      (v_ex->>'exercise_id')::uuid,
      coalesce(nullif(v_ex->>'sort_order', '')::int, 0),
      nullif(v_ex->>'sets', '')::int,
      coalesce(v_ex->>'reps', ''),
      nullif(v_ex->>'intensity_pct', '')::int,
      coalesce(v_ex->>'tempo', ''),
      coalesce(v_ex->>'rest', ''),
      coalesce(nullif(v_ex->>'phase', ''), 'Work Block'),
      coalesce(v_ex->'advanced', '{}'::jsonb),
      ''
    );
  end loop;

  return p_program_id;
end;
$$;
