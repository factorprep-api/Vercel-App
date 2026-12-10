# Program Pathway — Audit & Regression Checklist

Version range audited: v1.14.0 – v1.14.2 (commits 2b9c5ae … b06cf19).
The program pathway is the core of the application. This document records the
full audit of every hop in the chain, the findings, the fixes, the database
invariants, and the regression checklist to run after ANY future change to
this pathway.

## 1. Pathway map

```
PROGRAM BUILDER (coach)
  draft cards (phase/exercise/sets/reps/intensity/tempo/rest/advanced)
  -> performSave -> 14+1 col rows
     -> uniqueProgramNames? updateProgram : saveFullProgram
        -> resolveProgramExercises (loud validation)
        -> save_program_atomic / update_program_atomic RPC (v1.14.1)
           [fallback: legacy client-side path]
  -> programs + program_exercises (sort_order, advanced jsonb)

PROGRAM LIBRARY (coach)
  -> fetchPrograms (paginated, row[14] = program UUID)
  -> Assign popup: assignProgramBulk
       -> owner-scoped program resolution (own > one public template)
       -> dedupe: skips already-active (athlete, program) pairs
  -> Remove popup: fetchVisibleAssignments -> archiveAssignments
       (status='archived' by athleteId+programId — id-safe, history kept)

PROGRAM VIEWER (athlete)
  -> getAthleteByEmail: synthesizes Program Assignment (names) + Program IDs
     from the assignments relation (active + unexpired) — single source of truth
  -> fetchPrograms -> workoutGroups (rows filtered by name, disambiguated by
     assigned program UUID when same-named programs exist)
  -> inputs captured per set (weight kg / time seconds / distance metres,
     athlete value > prescribed target > calculated target)
  -> saveSession: exercise resolution FIRST (paginated fetchAllExercises +
     lowercase map; a library fetch failure aborts loudly BEFORE anything
     is written)
     -> session_logs row (duration/RPE from sRPE modal, RPE 1-10)
     + ONE logbook_entries row PER SET + batched 1RM auto-capture
     (100% sets, Epley, only if it beats the current max)
MY PROGRESS (athlete)
  -> fetchLogbookByAthlete (select *, nulls preserved)
  -> History Vault: program-definition skeleton + logbook join
  -> exercise history: per-exercise recent values (em dash for never-captured)
  -> edit set: blank clears (null), updateLogbookEntry

COACH RESULTS (coach)
  -> calcSetVolume: sets (default 1) x reps x weight
     (weight estimated from intensity % x 1RM when not logged)
  -> zone volumes, weekly frequency, progression (estimated 1RM/week), CSV
```

## 2. Audit findings & fixes

| # | Severity | Finding | Fix | Commit |
|---|----------|---------|-----|--------|
| RPE | critical | saveSession wrote actual_rpe=0 (violates session_logs_actual_rpe_check 1-10); modal values never reached it; double session_logs write via saveScheduleSession | saveSession is the single writer; RPE validated 1-10; sRPE modal always shown | 8ba5899 |
| Z1 | high | time/distance actuals never stored (truncated into int reps column); zeros displayed for never-captured values | metric_time_s / metric_dist_m columns; nulls preserved; em dash display | 2b9c5ae |
| V1 | high | time/distance history-recall targets parsed the integer reps count as seconds/metres (garbage targets) | recall reads stored seconds/metres first; legacy parse only for pre-column rows; unit-safe (km normalised) | acdb5b5 |
| V2 | low | unmatched-exercise warning returned early and skipped 1RM auto-capture | warning carried to final result | acdb5b5 |
| V3 | low | blank set edits wrote 0 | blank clears (null) end to end | acdb5b5 |
| F1 | high | no atomicity: mid-save failure left orphaned empty program (new save) or wiped all exercises (edit save) | save_program_atomic / update_program_atomic RPCs (one transaction), graceful fallback | eeb6c69 |
| F2 | high | assignProgramBulk matched programs by name only — same-named programs across owners all got assigned | owner-scoped resolution: own program wins, else ONE public template | eeb6c69 |
| F3 | low | corrupt advanced JSON silently became {} | warning surfaced in builder toast | eeb6c69 |
| F4 | low | blank logbook edits wrote 0 | null (see V3) | eeb6c69 |
| L1 | high | athlete-side program matching by NAME merged same-named programs from different owners | program UUIDs threaded through fetchPrograms/fetchAthletes/getAthleteByEmail; viewer matches by id when duplicates exist | ce1fc2f |
| L2 | medium | repeat assigns created duplicate active rows | active-pair dedupe in assignProgramBulk | ce1fc2f |
| L3 | low | dead updateAssignment export carried the old name-fan-out bug | removed | ce1fc2f |
| C1 | medium | calcSetVolume read sets (undefined) and weight (wrong field) — volume always 0 | sets default 1 (row-per-set), weight from wt | 2b9c5ae |
| C2 | medium | progression chart: same sets bug — estimated 1RM per week never computed | sets default 1 | b06cf19 |
| SE1 | critical | saveSession resolved exercises via a bare un-paginated .select() run AFTER the session insert: PostgREST caps every response at 1,000 rows (the exercises table holds 3,000+), so the name->id map was silently truncated — every exercise outside the window failed the exact-name match and was dropped from the logbook, surfacing as "not found in the exercise library" for the athlete's WHOLE program. The same cap applied to the un-paginated programs fetch. Secondary: the 1RM loop did 2 sequential round-trips per 100% set (a full-body program = 40+ round-trips), and supabase-js has no request timeout, so one hung request left the sRPE modal stuck on "Saving..." forever with no error | library resolution moved BEFORE the session insert via paginated fetchAllExercises + lowercase map (a fetch failure now aborts loudly, nothing written); programs fetch paginated too; 1RM capture batched to ONE read + ONE bulk insert (strongest 100% set per exercise wins — same end state); executeSave hardened with a 60s timeout race + finally so "Saving..." can never stick | (this commit) |
| SE2 | high | the M1 claim ("fetchMedicalLogs was the last silent-truncation read in the app") was wrong: seven more GROWING-table reads were bare un-paginated selects — fetchLogbookByAthlete (the athlete's ENTIRE training history; truncation corrupts History Vault, viewer target recall and coach volume math), fetchSchedule (club-wide schedule_sessions AND session_logs; sessions silently vanish and proposal->log merges fail), fetchWellnessLogs, fetchCycleLogs, getLatestMaxes, fetchAthletes (club roster) and fetchAttachablePrograms. Same bug class as SE1 — all hit the PostgREST 1,000-row cap as data grows | shared pagedSelect helper (fresh query builder per page, short page terminates the walk); all seven reads now walk pages; bounded reads (today/2-day windows, limit(1) lookups) left as-is | (this commit) |
| SE3 | medium | no idempotency on session-linked completion: re-opening a completed proposal's paperclip link and saving again inserts a SECOND session_logs row for the same session_id (double-counted load) plus a duplicate set of logbook entries — the DB has no unique constraint on session_id and the schedule's Actual flip does not remove the link | pre-insert guard in saveSession's session-linked branch: an existing non-deleted log for that session_id returns a clear error directing the athlete to the discreet edit on the schedule card | (this commit) |

## 3. Database invariants (run after changes; ALL must return zero rows)

```sql
-- no orphaned/empty programs
select p.id from programs p
left join program_exercises pe on pe.program_id = p.id
group by p.id having count(pe.id) = 0;

-- no same-named programs across owners
select name from programs
group by name having count(distinct owner_user_id) > 1;

-- no corrupt advanced blobs
select id from programs where id in (
  select program_id from program_exercises
  where advanced is not null and jsonb_typeof(advanced::jsonb) is distinct from 'object');

-- no duplicate active assignments
select athlete_id, program_id, count(*) from assignments
where status = 'active' group by athlete_id, program_id having count(*) > 1;

-- no session logs with out-of-range RPE
select id from session_logs where actual_rpe < 1 or actual_rpe > 10;
```

Required DB objects (idempotent scripts in src/databases/):
- logbook_metric_types_v1.14.0.sql — metric_time_s / metric_dist_m columns
- program_atomic_save_v1.14.1.sql — save_program_atomic / update_program_atomic RPCs
- trigger trg_archive_session_assignment on session_logs (pre-existing)

## 4. Regression test matrix (run after ANY change to this pathway)

Builder:
1. Create program (3+ exercises, mixed phases, weight targets) -> save ->
   library preview + Viewer render all, order preserved.
2. Load -> edit in place -> save -> assignments/history intact (same id).
3. Load -> rename -> save as new -> original untouched.
4. Delete program -> assignments removed, history rows survive.
5. Save-as-new from another coach's public template name -> assign ->
   athlete receives exactly ONE program with THAT copy's exercises.
6. Simulated mid-save failure (offline) -> no orphan/empty program rows.

Viewer / session save:
7. Weight exercise: logged weight feeds history; 100% set updates 1RM.
8. Time exercise: save -> Vault shows real time -> next session target
   scales correctly (e.g. 60s at 80% -> 75s).
9. Distance exercise: same, unit-safe (m and km entries).
10. Duration + RPE modal: saves once; exactly one session_logs row; RPE 1-10.
11. Blank metrics save -> em dash (never 0) everywhere.

My Progress:
12. History Vault shows every exercise of the program (definition skeleton).
13. Exercise history per exercise shows recent real values.
14. Edit set: update persists + local refresh; blank clears to em dash.
15. Cycle tracking: hidden for recorded males on Wellness + My Progress;
    visible for female/unknown; coach views unchanged.

Coach Results:
16. Total volume / zone volumes compute from real rows (weight and
    intensity-estimated).
17. Progression chart (estimated 1RM/week) computes.
18. CSV export: correct sets, blanks for uncaptured weight.

19. Library past the cap (viewer/session save, SE1): save a session for a
    program whose exercises fall outside the first 1,000 library rows
    (e.g. alphabetically late names) -> ZERO "not found" warnings and every
    set logged in the logbook.
20. Save resilience (SE1): an interrupted/hung request recovers the sRPE
    modal within ~60s with an honest error — "Saving..." never sticks.
21. 1RM capture: one 100% set above the current max writes exactly one
    athlete_maxes row; sub-max sets and coach-entered higher maxes are
    untouched (batched path preserves the old per-set outcome).
22. Growing-table reads (SE2): with >1,000 rows in logbook_entries /
    session_logs / wellness_logs, History Vault, schedules and wellness
    views still show EVERY row (paged reads) — nothing silently vanishes.
23. Double completion (SE3): completing a proposal twice (re-open the
    paperclip link after a save) is refused with a clear message — no
    second session_logs row, no duplicated logbook sets.
24. Roster (SE2): a club past 1,000 athletes still renders the full roster
    (fetchAthletes is paged).
