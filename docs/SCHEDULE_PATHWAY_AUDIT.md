# Schedule Pathway — Audit & Regression Checklist

Audited at v1.14.2 (commit 95dcdab). Companion to PROGRAM_PATHWAY_AUDIT.md —
the schedule is the most coupled pathway to the program flow: proposals carry
attached programs, completions write session_logs, and transient assignments
auto-archive by trigger.

## 1. Pathway map

```
COACH (CoachSchedule)
  propose: saveScheduleSession per athlete -> Branch 2 (schedule_sessions row:
           proposed_mins/rpe/load, attached_program_id, transient 4-day assignment)
  edit:    updateScheduleProposal (planned) + updateSessionLog (actuals,
           audit_mode modified, coach-noted)
  delete:  blocked when completion logs exist

ATHLETE (AthleteSchedule)
  complete: sRPE flow -> exact (proposed values) / modified / injury
            -> Branch 1 -> session_logs row linked by session_id
            (flips to Actual; trg_archive_session_assignment archives the
            transient assignment)
  manual log -> Branch 3 (session_id null)
  attached program -> paperclip -> Program Viewer with linkedSessionId

DISPLAY: fetchSchedule merges proposals + linked logs (display-only merge)
```

## 2. Findings & fixes

| # | Severity | Finding | Fix | Commit |
|---|----------|---------|-----|--------|
| S1 | medium | exact completion of a proposal with invalid planned RPE (legacy rows) wrote actual_rpe 0 -> check violation | directs athlete to Modified flow with clear message; client-side RPE range validation | 95dcdab |
| S2 | medium | updateScheduleProposal partial edit recomputed proposed_load with the absent field as 0 (load wipe) | reads stored row and merges before recomputing | 95dcdab |
| S3 | low | fetchAttachablePrograms name-dedupe picked arbitrarily among same-named programs | prefers coach's own row | 95dcdab |
| S4 | info | fetchSchedule pulls all rows then filters client-side | observation; paginate/server-filter when scale demands | - |
| S5 | info | coach group edit is parallel, non-atomic; failures surfaced honestly | acceptable | - |

## 3. Database invariants (run after changes; must return zero rows)

```sql
-- proposals with invalid RPE
select id from schedule_sessions
where proposed_rpe is null or proposed_rpe not between 1 and 10;

-- proposals with minutes but no RPE (load cannot be computed)
select id from schedule_sessions
where proposed_mins > 0 and (proposed_rpe is null or proposed_rpe = 0);
```

## 4. Regression test matrix

1. Propose a session to 2 athletes (mins + RPE + attached program) -> both
   see it; transient assignment expires in 4 days if never completed.
2. Complete exact -> session flips to Actual, one session_logs row linked.
3. Complete modified / injury -> audited actuals, prefix in notes.
4. Coach group-edit planned values -> load recomputes correctly; edit ONLY
   minutes -> RPE (and load) preserved (S2).
5. Coach edit of completed actuals -> audit_mode modified, coach-noted.
6. Delete: blocked when logs exist; succeeds when not.
7. Attach a program with a same-named copy from another coach -> the coach's
   own copy is the one offered/attached (S3).
8. Manual log -> standalone entry (session_id null), RPE slider 1-10.
9. Proposed session with attached program -> paperclip opens Program Viewer
   linked; completing there flips the proposal to Actual.
