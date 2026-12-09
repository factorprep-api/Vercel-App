# Nutrition Pathway — Audit & Regression Checklist

Audited at v1.14.2. Self-contained pathway (foods, meal archetypes, custom
meals, nutrition_logs, daily-totals view, energy balance) — the most actively
developed area (v1.8 -> v1.9.27) but nothing in it feeds other pathways.

## 1. Model (verified)

```
foods (per-100g macros) + favorites
meal_archetypes + quality_tier_modifiers + portion_size_scalars
custom_meals (starred, athlete-owned)
nutrition_logs (denormalised items jsonb, one row per day per context:
  free-form session_log_id IS NULL, session-anchored separate rows)
body_measurements + athletes.sex/birth_year/height_cm -> energy balance
v_athlete_daily_nutrition view (security_invoker = true -> respects caller RLS)
```

Write path: saveNutritionLog finds today's row per context (free-form vs
session-anchored), MERGES new items, returns the row id so per-item deletes
(updateNutritionItems) always have a real id (v1.9.x fix).
RLS: nl_select (own for athletes / club-wide for coaches), nl_update/insert/
delete own-only. selfOnly mode (v1.9.27) keeps the athlete pod scoped by
athlete_id UUID, never display name.

## 2. Findings (all low/informational — no code changes required now)

| # | Severity | Finding | Note |
|---|----------|---------|------|
| N1 | low | saveNutritionLog is read-merge-write (not atomic): two rapid saves could drop an item. Single-user logging makes this unlikely; a saving-state guard exists in the UI | acceptable; revisit if multi-device logging becomes common |
| N2 | info | items jsonb is not DB-validated; the totals view null-guards malformed rows | shape evolves client-side by design |
| N3 | info | athlete resolution falls back to case-insensitive NAME match (shared pattern across the app: saveSession, resolveAthleteRow) — duplicate athlete names would mis-resolve. The selfOnly pod path resolves by user_id (safe) | consider enforcing unique athlete names app-wide |
| N4 | info | energy balance silently requires complete body profile (sex/birth year/height/weight) — verified consistent with the cycle-gating data source | - |

## 3. Database invariants (run after changes)

```sql
-- orphaned logs (deleted athlete rows cascade; this should be empty)
select nl.id from nutrition_logs nl
left join athletes a on a.id = nl.athlete_id
where nl.deleted_at is null and a.id is null;

-- duplicate same-day same-context rows (merge logic relies on one row)
select athlete_id, entry_date, session_log_id, count(*)
from nutrition_logs where deleted_at is null
group by athlete_id, entry_date, session_log_id having count(*) > 1;
```

## 4. Regression test matrix

1. Log a meal free-form -> appears in today's row; log again -> merges, no
   duplicate row (N/dupe check).
2. Log from a completed session (session-anchored) -> separate row, linked.
3. Delete an item -> updateNutritionItems rewrite persists; totals drop.
4. Daily totals view matches the client-side sums for the same day.
5. Coach sees club athletes' logs; athlete sees only their own (selfOnly).
6. Energy balance: complete body profile -> card renders; incomplete ->
   card hidden (never invents data); planned-session fallback when nothing
   logged yet.
7. Favorites (food + meal) and custom meals: add/star/delete round-trips.
