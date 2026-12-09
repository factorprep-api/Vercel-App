# Medical/Treatment & Auth — Audit & Regression Checklist

Audited at v1.14.2. Final pathways in the audit series.

## 1. Medical / Treatment

```
medical_entries: injuries/clinical updates per athlete; logged_by set by
  trigger from auth.uid() (immutable) - staff audit trail; soft delete
RLS: ml_select/insert/update via the medical-staff gatekeepers
  (viewer_is_medical_staff: team coach / club admin / assigned therapist)
treatment: therapist profiles, slots, bookings (book/cancel/complete),
  bookings link to injuries
```

Healthy: gatekeeper-based RLS (coach-of-athlete / club admin / assigned
therapist), trigger-set logger identity, soft deletes, resolved-date flow,
treatment booking lifecycle.

### Findings & fixes

| # | Severity | Finding | Fix | Commit |
|---|----------|---------|-----|--------|
| M1 | medium | fetchMedicalLogs hit the silent 1000-row PostgREST cap - older medical history would vanish for long-lived athletes | paginated (same pattern as fetchPrograms/fetchLibrary) | (this commit) |
| M2 | info | saveMedicalLog pain_level defaults to 0 when blank | 0 = no pain noted; acceptable | - |

### Invariants (run after changes)

```sql
-- orphaned medical entries (cascade should prevent)
select me.id from medical_entries me
left join athletes a on a.id = me.athlete_id
where me.deleted_at is null and a.id is null;

-- entries with an out-of-range pain level
select id from medical_entries where pain_level < 0 or pain_level > 10;
```

### Test matrix
1. Athlete logs an injury -> appears for their coach + club admin +
   assigned therapist; NOT for unrelated coaches/athletes.
2. Staff entry shows the logger name (staff audit trail) when not the athlete.
3. Resolve flow: is_resolved + date_resolved round-trip.
4. Book/cancel/complete a treatment slot against an open injury.
5. Long history (>1000 entries) still lists the oldest entries (M1).

## 2. Auth & Access

Thin and clean: self-registration upserts the caller's own athletes row on
user_id (role athlete, optional requested_club_id for the club-approval
flow); roles read from the athletes row via useAuth; admin fields protected
by the protect_athlete_admin_fields trigger; password reset via standard
Supabase flow; shop admin authority isolated in is_shop_admin RPC (not
client-visible). No findings. Optional future hardening: rate-limit reviews
are a Supabase-platform concern, not app code.
