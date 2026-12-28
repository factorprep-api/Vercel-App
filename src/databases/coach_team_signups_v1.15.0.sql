-- =====================================================================
-- FactorPrep v1.15.0 — COACH TEAMS + TEAM-BASED SIGNUP PATHWAY
-- =====================================================================
-- Idempotent migration. Safe to re-run. Run ONCE in test + prod.
--
-- DESIGN (agreed with product owner):
--   * A promoted coach (Coaching Kit) may run WITHOUT a team — self-coaching
--     stays exactly as it works today.
--   * A coach who coaches others creates their team from the Coach Hub
--     (auto-named "<First name>'s Team", freely renameable). Teams live in a
--     system club so the existing teams.club_id NOT NULL holds — invisible
--     plumbing, no shop/club admin power comes with it.
--   * The signup picker lists teams (with their club context) alongside
--     clubs; the signup stores requested_team_id. Pending signups surface to
--     THAT TEAM'S COACH, who approves from the Coach Hub.
--   * Approval anchors the athlete into the team's club AND inserts their
--     athlete_team_memberships row — program assignment then works via the
--     existing asg_write team-coach branch, with zero club setup.
--   * Clubs stay as they are: multiple teams, multiple coaches, provisioned
--     manually (POA). approve_club_request / Manage Shop are unchanged.
--
-- THIS MIGRATION:
--   1. athletes.requested_team_id — the team a signup asked to join.
--   2. The system club 'FactorPrep Coach Teams' at a fixed UUID (home of
--      all self-created coach teams).
--   3. create_coach_team() — one call from the Coach Hub: validates the
--      caller is a coach, creates their team + team_memberships row.
--      Idempotent: returns the existing team if they already have one.
--   4. approve_team_request() — the coach's one-click approve: anchors the
--      athlete into the team's club, clears the request, adds the
--      athlete_team_memberships row. Permission: coach of that team, club
--      admin of its club, or the shop admin.
--   5. protect_athlete_admin_fields() widened — a team coach may anchor an
--      athlete into the club their own team belongs to (approve flow).
--   6. athletes_select widened — the coach of the requested team sees
--      pending signups (mirrors the v1.10.1 requested_club_id clause).
--   7. teams_update widened — a team coach may rename their own team.
--   8. teams_signup_select — team names readable by everyone so the signup
--      picker can offer them before login (mirrors clubs_signup_select).
--   9. asg_write widened — a coach may SELF-ASSIGN their own program (the
--      Program Library already offered "assign to yourself"; solo
--      self-coached coaches no longer need a team for that). Coach->athlete
--      assignments still require team/club, unchanged.
--
-- THE CLIENT HALF SHIPS IN THE SAME VERSION (no SQL needed for it):
--   * Login picker: Teams (club · team) + Clubs + individual; the request
--     rides through createAthlete({ requestedTeamId }).
--   * Coach Hub: the "self-coaching or create a team" card, team rename,
--     and the pending-signups Approve card.
--   * Program Library: assignment failures now EXPLAIN themselves (the real
--     DB reason reaches the toast instead of a bare "Assignment failed").
-- =====================================================================

-- ============ 1. SCHEMA ============

alter table public.athletes
  add column if not exists requested_team_id uuid
    references public.teams(id) on delete set null;

create index if not exists idx_athletes_requested_team
  on public.athletes(requested_team_id);

-- ============ 2. SYSTEM CLUB FOR COACH TEAMS ============
-- teams.club_id is NOT NULL, so self-created coach teams need a home club.
-- Fixed UUID = idempotency. This club has NO members and NO admins — it
-- confers no authority; it exists only so team rows satisfy the FK.
-- A coach invited into a real club later works exactly as before.

insert into public.clubs (id, name)
values ('00000000-0000-0000-0000-0000000aa101', 'FactorPrep Coach Teams')
on conflict (id) do nothing;

-- ============ 3. CREATE MY TEAM ============
-- Called from the Coach Hub card. SECURITY DEFINER because the coach has no
-- insert rights on teams (teams_insert is club-admin-only) and must not
-- need the system club id in the client. One auto team per coach in the
-- system club — calling again returns the existing team (idempotent).

create or replace function public.create_coach_team(p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid;
  v_role text;
  v_club uuid := '00000000-0000-0000-0000-0000000aa101';
  v_team uuid;
  v_clean text;
begin
  v_user := (select auth.uid());
  if v_user is null then
    raise exception 'Not signed in.';
  end if;

  -- Coaching access required (mirrors the Coaching Kit role flip).
  select role into v_role from public.athletes
    where user_id = v_user limit 1;
  if v_role is null or v_role <> 'coach' then
    raise exception 'Coaching access is required to create a team.';
  end if;

  v_clean := btrim(coalesce(p_name, ''));
  if v_clean = '' then
    raise exception 'Team name is required.';
  end if;
  if length(v_clean) > 60 then
    raise exception 'Team name is too long (60 characters max).';
  end if;

  -- Idempotent: the coach's existing auto team wins — return it untouched.
  select t.id into v_team
    from public.teams t
    join public.team_memberships tm on tm.team_id = t.id
    where tm.user_id = v_user and t.club_id = v_club
    limit 1;
  if v_team is not null then
    return v_team;
  end if;

  insert into public.teams (club_id, name) values (v_club, v_clean)
    returning id into v_team;

  insert into public.team_memberships (team_id, user_id)
    values (v_team, v_user);

  return v_team;
end;
$function$;

-- ============ 4. APPROVE A TEAM SIGNUP ============
-- One click from the Coach Hub pending-signups card. Anchors the signup
-- into the team's club AND adds their athlete_team_memberships row, so the
-- coach can immediately assign programs (asg_write team-coach branch),
-- schedule sessions and see their results.

create or replace function public.approve_team_request(p_athlete_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_team uuid;
  v_club uuid;
begin
  select requested_team_id into v_team
    from public.athletes
    where id = p_athlete_id and primary_club_id is null;
  if not found or v_team is null then
    raise exception 'No pending team signup for this athlete.';
  end if;

  select club_id into v_club from public.teams where id = v_team;

  -- Permission: the coach of that team, an admin of its club, or the shop
  -- admin (same authority ladder as approve_club_request).
  if not public.is_shop_admin()
     and not public.user_is_team_coach(v_team)
     and v_club not in (select public.get_user_admin_club_ids()) then
    raise exception 'Only that team''s coach or a club admin can approve this request.';
  end if;

  update public.athletes
    set primary_club_id = v_club,
        requested_team_id = null,
        requested_club_id = null
    where id = p_athlete_id;

  insert into public.athlete_team_memberships (athlete_id, team_id)
    values (p_athlete_id, v_team)
    on conflict (athlete_id, team_id) do update
      set is_active = true,
          left_at = null;

  return 'OK';
end;
$function$;


-- ============ 5. TRIGGER UPDATE ============
-- protect_athlete_admin_fields(): a team coach may anchor an athlete into
-- the club their own team belongs to (approve_team_request lands here).
-- Every other branch of the trigger is unchanged.

create or replace function public.protect_athlete_admin_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.role is distinct from old.role
     or new.primary_club_id is distinct from old.primary_club_id then
    -- v1.5.0: the paddle-webhook Edge Function runs as service_role (no
    -- user JWT, auth.uid() is NULL). It must be able to elevate an athlete
    -- to 'coach' on Coaching Kit subscribe and demote on cancel.
    if coalesce(auth.role(), '') = 'service_role' then
      return new;
    end if;
    -- v1.10.1: the shop admin anchors stray signups (Manage Shop).
    if public.is_shop_admin() then
      return new;
    end if;
    if not exists (
      select 1 from public.club_memberships
      where user_id = (select auth.uid()) and role = 'admin'
    ) then
      -- v1.15.0: a team coach anchoring an athlete into THEIR team's club
      -- (the approve_team_request flow) is legitimate.
      if exists (
        select 1 from public.team_memberships tm
        join public.teams t on t.id = tm.team_id
        where tm.user_id = (select auth.uid())
          and t.club_id = new.primary_club_id
      ) then
        return new;
      end if;
      raise exception 'role and primary_club_id are admin-controlled fields.';
    end if;
  end if;
  return new;
end;
$function$;


-- ============ 6. PENDING SIGNUP VISIBILITY ============
-- athletes_select is replaced so the COACH of the requested team sees
-- pending signups (same shape as the v1.10.1 requested_club_id clause).
-- Matches policies.sql exactly.

drop policy if exists athletes_select on public.athletes;
create policy athletes_select on public.athletes for select
  using (
    (user_id = auth.uid())
    or primary_club_id in (select get_user_admin_club_ids())
    or exists (select 1 from athlete_team_memberships m
               where m.athlete_id = athletes.id
                 and (user_is_team_coach(m.team_id)
                   or exists (select 1 from teams t
                              where t.id = m.team_id
                                and t.club_id in (select get_user_admin_club_ids()))))
    -- v1.10.1: pending club requests — admins of the requested club
    or (primary_club_id is null
        and requested_club_id in (select get_user_admin_club_ids()))
    -- v1.15.0: pending team requests — the coach of the requested team
    or (primary_club_id is null
        and requested_team_id in (select team_id from team_memberships
                                  where user_id = (select auth.uid())))
    -- v1.10.1: safety net — the shop admin sees any unanchored signup
    or (primary_club_id is null and public.is_shop_admin())
  );

-- ============ 7. TEAM RENAME PERMISSION ============
-- The coach who owns the auto team may rename it ("Sarah's Team" -> their
-- chosen name). Club admins keep full team control (unchanged).

drop policy if exists teams_update on public.teams;
create policy teams_update on public.teams for update
  using (
    club_id in (select get_user_admin_club_ids())
    or user_is_team_coach(id)
  )
  with check (
    club_id in (select get_user_admin_club_ids())
    or user_is_team_coach(id)
  );

-- ============ 8. TEAMS READABLE FOR THE SIGNUP PICKER ============
-- Team names are public-facing (like club names since v1.10.1) and the
-- signup form needs id + name before login. The member/admin visibility
-- of teams_select stays in force for every other read path.

drop policy if exists teams_signup_select on public.teams;
create policy teams_signup_select on public.teams for select
  to anon, authenticated
  using (true);

-- ============ 9. SELF-ASSIGNMENT FOR SELF-COACHED COACHES ============
-- asg_write is replaced: a coach may always assign their OWN program to
-- THEMSELVES. The Program Library UI has allowed selecting yourself since
-- the "role !== coach" restriction was removed, but the policy still
-- demanded team/club membership for the target athlete — so a solo
-- self-coached coach (Coaching Kit, no team, the exact case this release
-- creates) hit the same RLS wall as the pending-signup bug. The
-- program-ownership requirement is untouched: self-assignment only ever
-- applies to programs the assigner owns. Coach->athlete assignments keep
-- requiring team/club exactly as before.

drop policy if exists asg_write on public.assignments;
create policy asg_write on public.assignments for all
  using (
    exists (select 1 from programs p
            where p.id = assignments.program_id
              and p.owner_user_id = auth.uid())
    and (
      -- v1.15.0: self-assignment — your own athletes row, your own program
      exists (select 1 from athletes a
              where a.id = assignments.athlete_id
                and a.user_id = auth.uid())
      or exists (select 1 from athlete_team_memberships m
                 where m.athlete_id = assignments.athlete_id
                   and user_is_team_coach(m.team_id))
      or exists (select 1 from athletes a
                 join club_memberships cm on cm.club_id = a.primary_club_id
                 where a.id = assignments.athlete_id
                   and cm.user_id = auth.uid()
                   and cm.role = 'admin')
    )
  ) with check (
    exists (select 1 from programs p
            where p.id = assignments.program_id
              and p.owner_user_id = auth.uid())
    and (
      exists (select 1 from athletes a
              where a.id = assignments.athlete_id
                and a.user_id = auth.uid())
      or exists (select 1 from athlete_team_memberships m
                 where m.athlete_id = assignments.athlete_id
                   and user_is_team_coach(m.team_id))
      or exists (select 1 from athletes a
                 join club_memberships cm on cm.club_id = a.primary_club_id
                 where a.id = assignments.athlete_id
                   and cm.user_id = auth.uid()
                   and cm.role = 'admin')
    )
  );

-- =====================================================================
-- DONE. Verify (SQL Editor):
--   select column_name from information_schema.columns
--     where table_name = 'athletes' and column_name = 'requested_team_id';
--   select id, name from public.clubs
--     where id = '00000000-0000-0000-0000-0000000aa101';
--   select proname from pg_proc
--     where proname in ('create_coach_team', 'approve_team_request');
--   select policyname from pg_policies
--     where tablename in ('athletes', 'teams', 'assignments') order by policyname;
--   -- should list: athletes_select, asg_write, teams_update, teams_signup_select
-- =====================================================================