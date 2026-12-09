# Exercise Library — Audit & Regression Checklist

Audited at v1.14.2. The library feeds the Program Builder and Viewer — the
"exercises can only be selected from the library" guarantee depends on it.

## 1. Model

```
exercises: exercise_name, video_url, muscle_category, metric_type
  (null | weight | time | distance), is_public, owner_user_id
RLS: select  = public OR own OR assigned-via-program (athletes see what they need)
     insert  = own AND private; admin public inserts via ex_admin_public_insert
     update/delete = owner only (admins: ex_admin_public_update/delete)
Builder resolves exercises by LOWERCASE NAME -> id (resolveProgramExercises)
Programs/history reference exercise IDs -> renames propagate everywhere
```

## 2. Findings & fixes

| # | Severity | Finding | Fix | Commit |
|---|----------|---------|-----|--------|
| E1 | medium | no duplicate-name guard: same name across owners/public made the builder's name-to-id resolution ambiguous (arbitrary row wins; wrong video/metric config possible) | case-insensitive duplicate check blocks add AND rename-to-existing | (this commit) |
| E2 | medium | deleting an exercise used by programs/history failed with a raw FK error | friendly pre-check: 'used by at least one program' / 'has logged history' | (this commit) |
| E3 | low | formula reps_only mapped to metric_type 'reps_only', which violates the DB check constraint (null|weight|time|distance only) - insert always failed; currently unreachable via the binary UI but a landmine | maps to null (no formula = reps-only downstream) | (this commit) |
| E4 | info | update/delete by name hit ALL owned same-named rows | subsumed by E1 (no new dupes); one-time cleanup if the duplicate query ever returns rows | - |
| E5 | info | admin public-edit policies verified applied in the live DB | confirmed via pg_policies | - |

Note: the exercise library UI creates exercises with weight-formula or none
only; time/distance metric exercises enter via seed/import. Worth a future
UI addition if coaches need to author them.

## 3. Database invariants (run after changes; must return zero rows)

```sql
-- duplicate exercise names
select exercise_name, count(*) from exercises
group by exercise_name having count(*) > 1;

-- exercises with an invalid metric_type (should be impossible - constraint)
select id from exercises
where metric_type is not null
  and metric_type not in ('weight','time','distance');
```

## 4. Regression test matrix

1. Add exercise -> appears in library + builder dropdown.
2. Add same name (any case) -> blocked with clear message (E1).
3. Rename exercise -> programs/history show the new name everywhere.
4. Rename to an existing name -> blocked (E1).
5. Delete unused exercise -> succeeds.
6. Delete exercise used by a program or with history -> friendly message,
   nothing deleted (E2).
7. Admin publishes public exercise -> visible to other coaches/athletes;
   non-admin cannot publish public.
