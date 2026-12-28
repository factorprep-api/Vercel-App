import { supabase } from './supabase';

// Local-clock date helper — 'today' must be the user's actual calendar day,
// never the UTC day (an evening log is still 'today' locally).
import { ymd } from './utils/cycleMath';

// ==========================================
// LIGHTWEIGHT PIPES
// ==========================================
export const fetchAthletes = async () => {
  try {
    // Paged (SE2): the club-wide roster read silently truncates at the
    // 1,000-row PostgREST cap once the roster grows past it.
    const { rows: athletesData, error: aErr } = await pagedSelect(() => supabase
      .from('athletes')
      .select('id, name, role, primary_club_id, user_id, coach_user_id, email, athlete_team_memberships(active_pods), assignments(status, expires_at, programs(name))'));

    if (aErr) return { athletes: [], error: aErr.message };

    // row[13] carries the matching assignment program UUIDs (v1.14.2) so
    // the viewer can match by id when same-named programs exist.
    const ATHLETE_SHEET_HEADER = ['Name', 'Role', 'PrimaryClub', 'CoachName', 'C4', 'C5', 'C6', 'C7', 'C8', 'Email', 'C10', 'Active Pods', 'Program Assignment', 'Program IDs'];

    const coachEmailByUserId = {};
    (athletesData || []).forEach(a => {
      if (a.user_id && a.email) coachEmailByUserId[a.user_id] = a.email;
    });

    const rows = (athletesData || []).map(a => {
      const row = Array(14).fill('');
      row[0] = a.name || '';
      row[1] = a.role || '';
      row[2] = a.primary_club_id || '';
      row[9] = a.email || '';

      if (a.coach_user_id) {
        row[3] = coachEmailByUserId[a.coach_user_id] || '';
      }

      // v1.5.0: no default injection — actual granted pods only, so a lack
      // of pods means the hub hides the pod cards (see fetchMyPods union).
      if (a.athlete_team_memberships && a.athlete_team_memberships.length > 0) {
        const pods = a.athlete_team_memberships[0].active_pods;
        row[11] = (pods && pods.length > 0) ? pods.join(', ') : '';
      } else {
        row[11] = '';
      }
      if (a.assignments && a.assignments.length > 0) {
        const activeAsg = a.assignments
          .filter(asg => asg.status === 'active' && asg.programs
            && (!asg.expires_at || new Date(asg.expires_at).getTime() > Date.now()));
        row[12] = activeAsg.map(asg => asg.programs.name).join(', ');
        row[13] = activeAsg.map(asg => asg.program_id).join(', ');
      }
      return row;
    });

    return { athletes: [ATHLETE_SHEET_HEADER, ...rows], error: null };
  } catch (error) { return { athletes: [], error: error.message }; }
};

export const fetchPrograms = async () => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    const currentUserEmail = user ? user.email : '';
    const currentUserId = user ? user.id : '';

    // Supabase/PostgREST caps each request at 1000 rows, so paginate until a
    // page comes back short (same pattern as fetchLibrary). Defensive: the
    // programs table is small today, but nothing here should silently
    // truncate when it grows past the cap.
    const PAGE_SIZE = 1000;
    const allPrograms = [];
    let from = 0;
    let page = null;
    do {
      const { data, error } = await supabase
        .from('programs')
        .select(`
          name, category, privacy, media_url, notes,
          owner_user_id,
          program_exercises (
            sets, reps, intensity_pct, tempo, rest, phase, advanced,
            exercises (exercise_name)
          )
        `) // CHANGED: exercises (name) -> exercises (exercise_name)
        .order('created_at', { ascending: false })
        // Preserve the saved exercise order: without this, the embedded
        // program_exercises come back in arbitrary PK (uuid) order, which
        // scrambled the Live Draft View in Program Builder on load.
        .order('sort_order', { ascending: true, foreignTable: 'program_exercises' })
        .range(from, from + PAGE_SIZE - 1);

      if (error) return { programs: [], error: error.message };

      page = data || [];
      allPrograms.push(...page);
      from += PAGE_SIZE;
    } while (page.length === PAGE_SIZE);

    // row[14] carries the program UUID (v1.14.2) so the viewer can match
    // assignments by id when same-named programs exist across owners.
    const PROGRAM_HEADER = ['Program Name', 'Category', 'Phase', 'Exercise Name', 'Sets', 'Reps', 'Intensity', 'Tempo', 'Rest Time', 'Notes', 'PrivacyLevel', 'OwnerEmail', 'MediaUrl', 'Advanced', 'ProgramId'];

    const rows = [PROGRAM_HEADER];
    for (const prog of allPrograms) {
      const ownerEmail = prog.owner_user_id === currentUserId ? currentUserEmail : 'other@example.com';
      const privacy = (prog.privacy || 'PUBLIC').toUpperCase();
      const media = prog.media_url || '';
      const notes = prog.notes || '';
      
      if (!prog.program_exercises || prog.program_exercises.length === 0) {
         const row = Array(15).fill('');
         row[0] = prog.name;
         row[1] = prog.category || '';
         row[9] = notes;
         row[10] = privacy;
         row[11] = ownerEmail;
         row[12] = media;
         row[14] = prog.id;
         rows.push(row);
         continue;
      }
      
      for (const pe of prog.program_exercises) {
         const row = Array(15).fill('');
         row[0] = prog.name;
         row[1] = prog.category || '';
         row[2] = pe.phase || '';
         row[3] = pe.exercises ? pe.exercises.exercise_name : ''; // CHANGED
         row[4] = pe.sets ?? '';
         row[5] = pe.reps || '';
         row[6] = pe.intensity_pct ?? '';
         row[7] = pe.tempo || '';
         row[8] = pe.rest || '';
         row[9] = notes;
         row[10] = privacy;
         row[11] = ownerEmail;
         row[12] = media;
         row[14] = prog.id;
         row[13] = typeof pe.advanced === 'object' ? JSON.stringify(pe.advanced) : (pe.advanced || '{}');
         rows.push(row);
      }
    }

    return { programs: rows, error: null };
  } catch (err) {
    return { programs: [], error: err.message };
  }
};

export const fetchLibrary = async () => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    const currentUserEmail = user ? user.email : '';
    const currentUserId = user ? user.id : '';

    // CHANGED: Supabase/PostgREST caps each request at 1000 rows regardless of
    // the range requested, so we paginate until a page comes back short.
    const PAGE_SIZE = 1000;
    const allRows = [];
    let from = 0;
    let page = null;

    do {
      const { data, error } = await supabase
        .from('exercises')
        .select('exercise_name, video_url, muscle_category, metric_type, is_public, owner_user_id')
        .order('exercise_name', { ascending: true })
        .range(from, from + PAGE_SIZE - 1);

      if (error) return { library: [], error: error.message };

      page = data || [];
      allRows.push(...page);
      from += PAGE_SIZE;
    } while (page.length === PAGE_SIZE);

    const LIB_HEADER = ['Name', 'Video', 'Muscle', 'Formula', 'IsPublic', 'Owner'];
    const rows = allRows.map(ex => {
      const row = Array(6).fill('');
      row[0] = ex.exercise_name || '';
      row[1] = ex.video_url || '';
      row[2] = ex.muscle_category || '';
      row[3] = ex.metric_type || '';
      row[4] = ex.is_public ? 'TRUE' : 'FALSE';

      if (ex.is_public) {
        row[5] = '';
      } else {
        row[5] = ex.owner_user_id === currentUserId ? currentUserEmail : 'other@example.com';
      }
      return row;
    });

    return { library: [LIB_HEADER, ...rows], error: null };
  } catch (err) {
    return { library: [], error: err.message };
  }
};

// ==========================================
// NEW POD PIPES (Wellness, Medical, Schedule)
// ==========================================
// Legacy Wellness_Logs sheet layout: Date, Email, Athlete, Grip, Feeling,
// Soreness, Sleep, Nutrition (consumers index positionally and slice(1))
const WELLNESS_SHEET_HEADER = ['Date','Email','Athlete','Grip','Feeling','Soreness','Sleep','Nutrition'];

export const saveWellnessLog = async (payload) => {
  try {
    let athleteId = null;
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data: mine } = await supabase.from('athletes').select('id').eq('user_id', user.id).maybeSingle();
      if (mine) athleteId = mine.id;
    }
    if (!athleteId && payload.athlete) {
      const { data: byName } = await supabase.from('athletes').select('id').ilike('name', payload.athlete).limit(1);
      if (byName && byName.length > 0) athleteId = byName[0].id;
    }
    if (!athleteId) return { status: 'Error', message: 'Athlete not found' };

    const num = (v) => (v !== undefined && v !== null && v !== '') ? Number(v) : null;
    // Local calendar day, not UTC — keeps the athlete's log on the day they logged
    const todayYMD = ymd(new Date());
    const logData = {
      grip_kg: num(payload.grip),
      feeling: num(payload.feeling),
      soreness: num(payload.soreness),
      sleep: num(payload.sleep),
      nutrition: num(payload.nutrition)
    };

    // Check if a wellness log already exists for this athlete today
    const { data: existing } = await supabase
      .from('wellness_logs')
      .select('id')
      .eq('athlete_id', athleteId)
      .eq('date', todayYMD)
      .is('deleted_at', null)
      .maybeSingle();

    if (existing) {
      // Update today's existing log
      const { error } = await supabase
        .from('wellness_logs')
        .update(logData)
        .eq('id', existing.id);
      if (error) return { status: 'Error', message: error.message };
    } else {
      // Insert new log for today
      const { error } = await supabase
        .from('wellness_logs')
        .insert({
          athlete_id: athleteId,
          date: todayYMD,
          ...logData
        });
      if (error) return { status: 'Error', message: error.message };
    }

    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const fetchWellnessLogs = async () => {
  try {
    // Paged (SE2): wellness_logs grows every day per athlete — a bare select
    // silently truncates at the 1,000-row cap.
    const { rows: logs, error } = await pagedSelect(() => supabase
      .from('wellness_logs')
      .select('date, grip_kg, feeling, soreness, sleep, nutrition, athletes(name, email)')
      .is('deleted_at', null)
      .order('date', { ascending: true }));
    if (error) return { data: [] };
    const rows = (logs || []).map(w => [
      w.date ? `${w.date}T00:00:00` : '',   // local-midnight so date displays correctly everywhere

      w.athletes ? w.athletes.email : '',    // email — CoachSchedule joins wellness by email
      w.athletes ? w.athletes.name : '',
      w.grip_kg ?? '',
      w.feeling ?? '',
      w.soreness ?? '',
      w.sleep ?? '',
      w.nutrition ?? ''
    ]);
    return { data: [WELLNESS_SHEET_HEADER, ...rows] };
  } catch { return { data: [] }; }
};

// ==========================================
// CYCLE TRACKING PIPE (v1.6.0) — opt-in
// menstrual cycle logs (cycle_logs table).
// Same adapter conventions as wellness: save
// resolves the athlete, fetch emits legacy
// sheet-row shape (header first).
// ==========================================
const CYCLE_SHEET_HEADER = ['Date','Email','Athlete','Kind','ID'];

export const saveCycleLog = async (payload) => {
  try {
    let athleteId = null;
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data: mine } = await supabase.from('athletes').select('id').eq('user_id', user.id).maybeSingle();
      if (mine) athleteId = mine.id;
    }
    if (!athleteId && payload.athlete) {
      const { data: byName } = await supabase.from('athletes').select('id').ilike('name', payload.athlete).limit(1);
      if (byName && byName.length > 0) athleteId = byName[0].id;
    }
    if (!athleteId) return { status: 'Error', message: 'Athlete not found' };

    // v1.12.0: 'cycle_tracking_off' is a pause bookmark, not a dated event —
    // it always inserts (the newest one wins) and skips the duplicate guard.
    // Resuming deletes the bookmark (deleteCycleLog) instead of inserting an
    // on-event, so a later period start resumes tracking by itself.
    const entryKind = ['missed_cycle', 'cycle_tracking_off'].includes(payload.entryKind)
      ? payload.entryKind
      : 'period_start';
    const entryDate = payload.date || new Date().toISOString().split('T')[0];

    // Guard against double-logging the same kind on the same day
    if (entryKind === 'period_start' || entryKind === 'missed_cycle') {
      const { data: existing } = await supabase
        .from('cycle_logs')
        .select('id')
        .eq('athlete_id', athleteId)
        .eq('entry_kind', entryKind)
        .eq('entry_date', entryDate)
        .is('deleted_at', null)
        .maybeSingle();
      if (existing) return { status: 'Success', duplicate: true };
    }

    const { error } = await supabase
      .from('cycle_logs')
      .insert({ athlete_id: athleteId, entry_kind: entryKind, entry_date: entryDate });
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const fetchCycleLogs = async () => {
  try {
    // Paged (SE2): cycle_logs grows unbounded.
    const { rows: logs, error } = await pagedSelect(() => supabase
      .from('cycle_logs')
      .select('entry_date, entry_kind, athletes(name, email)')
      .is('deleted_at', null)
      .order('entry_date', { ascending: true }));
    if (error) return { data: [] };
    const rows = (logs || []).map(c => [
      c.entry_date ? `${c.entry_date}T00:00:00` : '',
      c.athletes ? c.athletes.email : '',
      c.athletes ? c.athletes.name : '',
      c.entry_kind || 'period_start',
      c.id || ''
    ]);
    return { data: [CYCLE_SHEET_HEADER, ...rows] };
  } catch { return { data: [] }; }
};

// Soft-delete a cycle entry (athlete fixing a wrong date). RLS: athlete
// owns the row, admins may too.
export const deleteCycleLog = async (id) => {
  try {
    if (!id) return { status: 'Error', message: 'Missing entry ID.' };
    const { error } = await supabase
      .from('cycle_logs')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', id);
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// ==========================================
// NUTRITION POD PIPES (v1.8.2)
// ==========================================
// foods / v_food_scores are REFERENCE data (9,365 FNDDS + AUSNUT foods,
// scored over 17 directional nutrient axes — see scripts/nutrition_etl.mjs
// and scripts/simulate_scores.mjs).
// nutrition_logs stores items DENORMALIZED: each item carries the per-100g
// nutrient values + score captured at log time, so athlete/coach views
// compute daily totals client-side with zero joins (per plan §3).
// Item shape: { food_id, grams, name, portionLabel, kj100, protein100,
//               carbs100, fat100, fibre100, percentileScore, scoreAxes }
// raw_score is deliberately NOT in the client payload (view-only, for
// debug_scores.mjs): it is an audit/continuity figure, not a ranking.
// ==========================================

// Full food database for client-side search — the exercise-library pattern:
// load all 9,3xx FNDDS + AUSNUT foods once (merged with their percentile
// scores), cache in localStorage, then pages filter instantly with
// multi-word tokens. Foods only change when the ETL re-imports, and the
// background refetch on every page load keeps the cache self-healing.
// v1.9.4: fetchAllPages walks both tables in 1,000-row .range() chunks.
// PostgREST caps every response at Max Rows (1,000 live), so a single
// select silently truncated the database to its first 1,000 alphabetical
// rows — "Abalone … Bread, oatmeal" — and everything past it (lasagna
// included) never reached the client. id ordering keeps the walk stable;
// callers sort by description afterwards. A hard page stop guards against
// a runaway loop if a where-less fetch ever misbehaves.

const FOOD_DB_PAGE_SIZE = 1000; // live Supabase Max Rows
const FOOD_DB_MAX_PAGES = 50;   // hard stop: 50 × 1,000 = 50,000 rows

const fetchAllPages = async (table, select, orderCol = 'id') => {
  const rows = [];
  for (let page = 0; page < FOOD_DB_MAX_PAGES; page++) {
    const from = page * FOOD_DB_PAGE_SIZE;
    const { data, error } = await supabase
      .from(table)
      .select(select)
      .order(orderCol)
      .range(from, from + FOOD_DB_PAGE_SIZE - 1);
    if (error) return { rows: null, error: error.message };
    if (data) rows.push(...data);
    if (!data || data.length < FOOD_DB_PAGE_SIZE) break; // short page = last page
  }
  return { rows, error: null };
};

// Generic paged read for any GROWING table (logbook_entries, session_logs,
// wellness_logs, athlete_maxes, rosters...). PostgREST caps every response at
// 1,000 rows (live Max Rows) — a bare select on one of these silently drops
// everything past the cap. That is exactly how the exercise library broke
// session saves (SE1) and how the food DB once lost everything past
// "Bread, oatmeal". `build` must return a FRESH query builder each call
// (supabase builders are single-use thenables); filters and ordering live
// inside it, only the range window is applied here.
const PAGE_SIZE = 1000;
const pagedSelect = async (build) => {
  const rows = [];
  let from = 0;
  for (;;) {
    const { data, error } = await build().range(from, from + PAGE_SIZE - 1);
    if (error) return { rows: null, error: error.message };
    if (data) rows.push(...data);
    if (!data || data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return { rows, error: null };
};

export const fetchFoodDatabase = async () => {
  try {
    const [foodsRes, scoresRes] = await Promise.all([
      fetchAllPages('foods', 'id, source, description, category, portion_label, portion_grams, energy_kj, protein_g, carbohydrate_g, fat_total_g, fibre_g'),
      fetchAllPages('v_food_scores', 'id, percentile_score, score_axes, density_per_kj, score_axes_kj')
    ]);
    if (foodsRes.error) return { foods: [], error: foodsRes.error.message };
    if (scoresRes.error) return { foods: [], error: scoresRes.error.message };
    const scoreById = new Map((scoresRes.rows || []).map(s => [s.id, s]));
    const foods = (foodsRes.rows || []).map(f => ({
      id: f.id,
      description: f.description,
      source: f.source,
      category: f.category || '',
      portionLabel: f.portion_label || '',
      portionGrams: f.portion_grams != null ? Number(f.portion_grams) : null,
      kj100: f.energy_kj != null ? Number(f.energy_kj) : null,
      protein100: f.protein_g != null ? Number(f.protein_g) : null,
      carbs100: f.carbohydrate_g != null ? Number(f.carbohydrate_g) : null,
      fat100: f.fat_total_g != null ? Number(f.fat_total_g) : null,
      fibre100: f.fibre_g != null ? Number(f.fibre_g) : null,
      percentileScore: scoreById.get(f.id)?.percentile_score ?? null,
      scoreAxes: scoreById.get(f.id)?.score_axes ?? null,
      densityPerKj: scoreById.get(f.id)?.density_per_kj ?? null,
      scoreAxesKj: scoreById.get(f.id)?.score_axes_kj ?? null
    })).sort((a, b) => a.description.localeCompare(b.description));
    return { foods, error: null };
  } catch (err) { return { foods: [], error: err.message }; }
};

// ---- Favourites (v1.8.1): starred foods for one-tap repeat logging ----
// Same food shape as fetchFoodDatabase items so the page can treat them
// identically. Scores come from v_food_scores (no FK to a materialized
// view, so it's a second query keyed by id).
// NOTE: fat_total_g must be in the join — without it every favourite logged
// from a chip carried fat100: undefined, so fat totals silently under-counted.

export const fetchFoodFavorites = async () => {
  try {
    const { data, error } = await supabase
      .from('nutrition_favorites')
      .select('id, food_id, created_at, foods(description, source, category, portion_label, portion_grams, energy_kj, protein_g, carbohydrate_g, fat_total_g, fibre_g)')
      .order('created_at', { ascending: false });
    if (error) return { foods: [], error: error.message };
    const rows = data || [];
    const ids = rows.map(r => r.food_id).filter(Boolean);
    const scoreById = new Map();
    if (ids.length > 0) {
      const { data: scores, error: sErr } = await supabase
        .from('v_food_scores')
        .select('id, percentile_score, score_axes, density_per_kj, score_axes_kj')
        .in('id', ids);
      if (!sErr) (scores || []).forEach(s => scoreById.set(s.id, s));
    }
    const foods = rows
      .map(r => {
        const f = r.foods;
        if (!f) return null;
        return {
          id: r.food_id,
          description: f.description,
          source: f.source,
          category: f.category || '',
          portionLabel: f.portion_label || '',
          portionGrams: f.portion_grams != null ? Number(f.portion_grams) : null,
          kj100: f.energy_kj != null ? Number(f.energy_kj) : null,
          protein100: f.protein_g != null ? Number(f.protein_g) : null,
          carbs100: f.carbohydrate_g != null ? Number(f.carbohydrate_g) : null,
          fat100: f.fat_total_g != null ? Number(f.fat_total_g) : null,
          fibre100: f.fibre_g != null ? Number(f.fibre_g) : null,
          percentileScore: scoreById.get(r.food_id)?.percentile_score ?? null,
          scoreAxes: scoreById.get(r.food_id)?.score_axes ?? null,
          densityPerKj: scoreById.get(r.food_id)?.density_per_kj ?? null,
          scoreAxesKj: scoreById.get(r.food_id)?.score_axes_kj ?? null
        };
      })
      .filter(Boolean);
    return { foods, error: null };
  } catch (err) { return { foods: [], error: err.message }; }
};

export const addFoodFavorite = async (foodId) => {
  try {
    if (!foodId) return { status: 'Error', message: 'Missing food ID.' };
    let athleteId = null;
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data: mine } = await supabase.from('athletes').select('id').eq('user_id', user.id).maybeSingle();
      if (mine) athleteId = mine.id;
    }
    if (!athleteId) return { status: 'Error', message: 'Athlete not found' };
    const { error } = await supabase
      .from('nutrition_favorites')
      .upsert({ athlete_id: athleteId, food_id: foodId }, { onConflict: 'athlete_id,food_id', ignoreDuplicates: true });
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const removeFoodFavorite = async (foodId) => {
  try {
    if (!foodId) return { status: 'Error', message: 'Missing food ID.' };
    // RLS (nf_delete) restricts the delete to the owning athlete.
    const { error } = await supabase
      .from('nutrition_favorites')
      .delete()
      .eq('food_id', foodId);
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// ---- Meal favourites (v1.9.4): starred archetypes for Quick meals ----
// meal_favorites holds starred MEAL ARCHETYPES only; starred FOODS stay in
// nutrition_favorites (one source of truth per kind). Ids return newest
// star first so the Quick meals list reads most-recently-pinned at top.
// The page merges these ids with the full archetype list from
// fetchMealArchetypes — no join needed here.

export const fetchMealFavorites = async () => {
  try {
    const { data, error } = await supabase
      .from('meal_favorites')
      .select('archetype_id')
      .order('created_at', { ascending: false });
    if (error) return { ids: [], error: error.message };
    return { ids: (data || []).map(r => r.archetype_id), error: null };
  } catch (err) { return { ids: [], error: err.message }; }
};

export const addMealFavorite = async (archetypeId) => {
  try {
    if (!archetypeId) return { status: 'Error', message: 'Missing meal ID.' };
    let athleteId = null;
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data: mine } = await supabase.from('athletes').select('id').eq('user_id', user.id).maybeSingle();
      if (mine) athleteId = mine.id;
    }
    if (!athleteId) return { status: 'Error', message: 'Athlete not found' };
    const { error } = await supabase
      .from('meal_favorites')
      .upsert({ athlete_id: athleteId, archetype_id: archetypeId }, { onConflict: 'athlete_id,archetype_id', ignoreDuplicates: true });
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const removeMealFavorite = async (archetypeId) => {
  try {
    if (!archetypeId) return { status: 'Error', message: 'Missing meal ID.' };
    // RLS (mf_delete) restricts the delete to the owning athlete.
    const { error } = await supabase
      .from('meal_favorites')
      .delete()
      .eq('archetype_id', archetypeId);
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// ---- Custom meals (v1.9.14): athlete-built meals for Quick meals ----
// custom_meals rows are athlete-owned recipes (RLS cm_select/cm_insert/
// cm_star_update scope everything to the owning athlete; cm_delete also
// allows admin cleanup). items is a snapshot of the constituent foods at
// save time and totals were resolved client-side at save (gram-weighted
// means, same math as v_archetype_scores), so a saved meal never shifts
// when the food database is re-imported — a saved meal is a recipe card,
// not a live view (plan §A13). The mapped shape mirrors the archetype
// objects from fetchMealArchetypes exactly, so they merge into the same
// meals list: search, starring, usage-ranking and the three-tap log path
// all work without a single branch.

const mapCustomMealRow = (m) => {
  const t = (m.totals && typeof m.totals === 'object') ? m.totals : {};
  const items = Array.isArray(m.items) ? m.items : [];
  return {
    id: m.id,
    custom: true,
    name: m.name,
    componentsText: items.length > 0
      ? items.map(i => `${i.name} ×${Math.round(Number(i.grams) || 0)} g`).join(' · ')
      : null,
    mealSlots: [],
    baseGrams: t.base_grams != null ? Number(t.base_grams) : null,
    energyKj: t.energy_kj != null ? Number(t.energy_kj) : null,
    proteinG: t.protein_g != null ? Number(t.protein_g) : null,
    carbsG: t.carbs_g != null ? Number(t.carbs_g) : null,
    fatG: t.fat_g != null ? Number(t.fat_g) : null,
    fibreG: t.fibre_g != null ? Number(t.fibre_g) : null,
    percentileScore: t.percentile_score != null ? Number(t.percentile_score) : null,
    densityPerKj: t.density_per_kj != null ? Number(t.density_per_kj) : null,
    starred: !!m.starred
  };
};

export const fetchCustomMeals = async () => {
  try {
    const { data, error } = await supabase
      .from('custom_meals')
      .select('id, name, items, totals, starred, created_at')
      .order('created_at', { ascending: false });
    if (error) return { meals: [], error: error.message };
    return { meals: (data || []).map(mapCustomMealRow), error: null };
  } catch (err) { return { meals: [], error: err.message }; }
};

export const saveCustomMeal = async ({ name, items, totals }) => {
  try {
    if (!name || !String(name).trim()) return { status: 'Error', message: 'Give the meal a name.' };
    if (!Array.isArray(items) || items.length === 0) return { status: 'Error', message: 'A meal needs at least one ingredient.' };
    let athleteId = null;
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data: mine } = await supabase.from('athletes').select('id').eq('user_id', user.id).maybeSingle();
      if (mine) athleteId = mine.id;
    }
    if (!athleteId) return { status: 'Error', message: 'Athlete not found' };
    // Snapshot raw (untiered) per-item values — the quality tier is chosen
    // at log time exactly like an archetype, so a saved meal is tier-neutral.
    const rows = items.map(i => ({
      food_id: i.food_id,
      name: i.name,
      grams: Number(i.grams) || 0,
      kj100: i.kj100 != null ? Number(i.kj100) : null,
      protein100: i.protein100 != null ? Number(i.protein100) : null,
      carbs100: i.carbs100 != null ? Number(i.carbs100) : null,
      fat100: i.fat100 != null ? Number(i.fat100) : null,
      fibre100: i.fibre100 != null ? Number(i.fibre100) : null,
      percentile_score: i.percentileScore != null ? Number(i.percentileScore) : null,
      density_per_kj: i.densityPerKj != null ? Number(i.densityPerKj) : null
    }));
    const t = totals || {};
    const { data, error } = await supabase
      .from('custom_meals')
      .insert({
        athlete_id: athleteId,
        name: String(name).trim(),
        items: rows,
        totals: {
          base_grams: t.baseGrams != null ? Number(t.baseGrams) : null,
          energy_kj: t.energyKj != null ? Number(t.energyKj) : null,
          protein_g: t.proteinG != null ? Number(t.proteinG) : null,
          carbs_g: t.carbsG != null ? Number(t.carbsG) : null,
          fat_g: t.fatG != null ? Number(t.fatG) : null,
          fibre_g: t.fibreG != null ? Number(t.fibreG) : null,
          percentile_score: t.percentileScore != null ? Number(t.percentileScore) : null,
          density_per_kj: t.densityPerKj != null ? Number(t.densityPerKj) : null
        },
        starred: false
      })
      .select('id, name, items, totals, starred, created_at')
      .single();
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success', meal: data ? mapCustomMealRow(data) : null };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const removeCustomMeal = async (id) => {
  try {
    if (!id) return { status: 'Error', message: 'Missing meal ID.' };
    // RLS (cm_delete) restricts the delete to the owning athlete (admins too).
    const { error } = await supabase
      .from('custom_meals')
      .delete()
      .eq('id', id);
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const toggleCustomMealStar = async (id, starred) => {
  try {
    if (!id) return { status: 'Error', message: 'Missing meal ID.' };
    // RLS (cm_star_update): only the owning athlete can flip their star.
    const { error } = await supabase
      .from('custom_meals')
      .update({ starred: !!starred, updated_at: new Date().toISOString() })
      .eq('id', id);
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// ---- Meal archetypes (v1.9): the three-tap meal path ----
// One round-trip of five small reference queries, merged client-side:
//   meal_archetypes        — id/name/meal_slots/display_order (active only)
//   v_archetype_scores     — weighted percentile_score + density_per_kj
//   v_archetype_nutrients  — kJ/protein/carbs/fat/fibre per NORMAL serve
//   quality_tier_modifiers — five tier multipliers (§5.2)
//   portion_size_scalars   — small/normal/large multipliers (worksheet §4)
// All reference data: no user scoping, RLS grants read to authenticated.
// The UI resolves grams at log time as base_grams × portion multiplier and
// snapshots the multipliers on the item (§5.3), so retuning the tables
// later never rewrites logged history.
export const fetchMealArchetypes = async () => {
  try {
    const [metaRes, scoresRes, nutrientsRes, tiersRes, portionsRes] = await Promise.all([
      supabase.from('meal_archetypes').select('id, slug, name, meal_slots, component_labels, component_weights, display_order').eq('active', true),
      supabase.from('v_archetype_scores').select('archetype_id, percentile_score, density_per_kj, component_count, scored_components'),
      supabase.from('v_archetype_nutrients').select('archetype_id, base_grams, energy_kj, protein_g, carbohydrate_g, fat_g, fibre_g'),
      supabase.from('quality_tier_modifiers').select('tier, score_multiplier, display_badge'),
      supabase.from('portion_size_scalars').select('portion_size, multiplier')
    ]);
    const firstErr = [metaRes, scoresRes, nutrientsRes, tiersRes, portionsRes].find(r => r.error)?.error;
    if (firstErr) return { archetypes: [], tiers: [], portions: [], error: firstErr.message };
    const scoreById = new Map((scoresRes.data || []).map(s => [s.archetype_id, s]));
    const nutById = new Map((nutrientsRes.data || []).map(n => [n.archetype_id, n]));
    const archetypes = (metaRes.data || [])
      .map(m => {
        const s = scoreById.get(m.id);
        const n = nutById.get(m.id);
        // v1.9.11: surface the recipe. component_labels/weights are parallel
        // arrays ("Eggs (whole)" ×3); rendered as one text line so the meal
        // picker and meal step can show what's in it without a new query.
        const comps = (Array.isArray(m.component_labels)
          && Array.isArray(m.component_weights)
          && m.component_labels.length > 0
          && m.component_labels.length === m.component_weights.length)
          ? m.component_labels.map((label, i) => ({ label, weight: Number(m.component_weights[i]) }))
          : null;
        return {
          id: m.id,
          slug: m.slug,
          name: m.name,
          componentsText: comps ? comps.map(c => `${c.label} ×${c.weight}`).join(' · ') : null,
          mealSlots: Array.isArray(m.meal_slots) ? m.meal_slots : [],
          displayOrder: m.display_order,
          baseGrams: n?.base_grams != null ? Number(n.base_grams) : null,
          energyKj: n?.energy_kj != null ? Number(n.energy_kj) : null,
          proteinG: n?.protein_g != null ? Number(n.protein_g) : null,
          carbsG: n?.carbohydrate_g != null ? Number(n.carbohydrate_g) : null,
          fatG: n?.fat_g != null ? Number(n.fat_g) : null,
          fibreG: n?.fibre_g != null ? Number(n.fibre_g) : null,
          percentileScore: s?.percentile_score != null ? Number(s.percentile_score) : null,
          densityPerKj: s?.density_per_kj != null ? Number(s.density_per_kj) : null,
          componentCount: s?.component_count != null ? Number(s.component_count) : null,
          scoredComponents: s?.scored_components != null ? Number(s.scored_components) : null
        };
      })
      .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0) || a.name.localeCompare(b.name));
    const tiers = (tiersRes.data || [])
      .map(t => ({ tier: t.tier, scoreMultiplier: Number(t.score_multiplier), badge: t.display_badge }));
    // Canonical display order for the quality chips (v1.9.12 ladder, low →
    // high leverage): processed → supermarket → local → organic → homegrown.
    // DB row order is not stable across re-seeds, so the order is enforced
    // here rather than relied on from the database.
    const TIER_ORDER = { processed: 0, supermarket: 1, local: 2, organic: 3, homegrown: 4 };
    tiers.sort((a, b) => (TIER_ORDER[a.tier] ?? 99) - (TIER_ORDER[b.tier] ?? 99));
    const portions = (portionsRes.data || [])
      .map(p => ({ portionSize: p.portion_size, multiplier: Number(p.multiplier) }))
      .sort((a, b) => a.multiplier - b.multiplier);
    return { archetypes, tiers, portions, error: null };
  } catch (err) { return { archetypes: [], tiers: [], portions: [], error: err.message }; }
};

// Append items to today's free-form nutrition log (creates the day's row on
// first save, merges into it afterwards). Date is the LOCAL calendar day —
// the same ymd() fix that keeps wellness logs on the athlete's actual day.
// sessionLogId is reserved for session-anchored fueling (plan §7.1); the
// athlete UI passes null for now.
export const saveNutritionLog = async ({ items, athlete, sessionLogId, date }) => {
  try {
    if (!Array.isArray(items) || items.length === 0) {
      return { status: 'Error', message: 'Nothing to log.' };
    }
    let athleteId = null;
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data: mine } = await supabase.from('athletes').select('id').eq('user_id', user.id).maybeSingle();
      if (mine) athleteId = mine.id;
    }
    if (!athleteId && athlete) {
      const { data: byName } = await supabase.from('athletes').select('id').ilike('name', athlete).limit(1);
      if (byName && byName.length > 0) athleteId = byName[0].id;
    }
    if (!athleteId) return { status: 'Error', message: 'Athlete not found' };

    const entryDate = date || ymd(new Date());

    // Find today's free-form row (session-anchored entries live separately)
    let q = supabase
      .from('nutrition_logs')
      .select('id, items')
      .eq('athlete_id', athleteId)
      .eq('entry_date', entryDate)
      .is('deleted_at', null);
    if (sessionLogId) q = q.eq('session_log_id', sessionLogId);
    else q = q.is('session_log_id', null);
    const { data: found } = await q.maybeSingle();
    const existing = found;

    if (existing) {
      const merged = [...(Array.isArray(existing.items) ? existing.items : []), ...items];
      const { error } = await supabase
        .from('nutrition_logs')
        .update({ items: merged })
        .eq('id', existing.id);
      if (error) return { status: 'Error', message: error.message };
      // v1.9.x fix: return the row id so the athlete UI can set logId for
      // items added before today's row existed at page load — otherwise the
      // per-item delete (updateNutritionItems) silently no-ops on a null id.
      return { status: 'Success', id: existing.id, items: merged };
    }

    const { data: inserted, error } = await supabase
      .from('nutrition_logs')
      .insert({
        athlete_id: athleteId,
        entry_date: entryDate,
        session_log_id: sessionLogId || null,
        items
      })
      .select('id, items')
      .single();
    if (error) return { status: 'Error', message: error.message };
    // Same fix as the update path: surface the new row's id to the caller.
    return { status: 'Success', id: inserted ? inserted.id : null, items: inserted ? inserted.items : items };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// Rewrite the items array of a specific log row (used by the per-item delete
// in the athlete UI). RLS (nl_update) only allows the owning athlete.
export const updateNutritionItems = async (logId, items) => {
  try {
    if (!logId) return { status: 'Error', message: 'Missing log ID.' };
    const { error } = await supabase
      .from('nutrition_logs')
      .update({ items })
      .eq('id', logId);
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// Recent nutrition logs visible to the signed-in user (RLS handles scoping:
// athletes see their own, coaches see their athletes'). Joins the athlete's
// name so coach pages can attribute logs. Items are denormalized, so views
// compute totals client-side. sessionLogId present on session-anchored entries.
//
// v1.9.27 (Amendment A15): selfOnly mode for the athlete's own nutrition pod.
// RLS (nl_select) DELIBERATELY returns club-wide rows to coaches/admins, and
// the athlete pod must never mix other athletes' meals into today's row pick,
// meal-usage ranking or Recents. Scoping is by athlete_id UUID resolved from
// auth.uid() (athletes.user_id → athletes.id) — never by display name.
export const fetchNutritionLogs = async (days = 30, { selfOnly = false } = {}) => {
  try {
    let myAthleteId = null;
    if (selfOnly) {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return { logs: [], error: 'Not signed in' };
      const { data: mine } = await supabase
        .from('athletes')
        .select('id')
        .eq('user_id', user.id)
        .maybeSingle();
      if (!mine) return { logs: [], error: null }; // signed-in user has no athlete row
      myAthleteId = mine.id;
    }
    const since = new Date();
    since.setDate(since.getDate() - days);
    let q = supabase
      .from('nutrition_logs')
      .select('id, entry_date, session_log_id, items, notes, athlete_id, athletes(name)')
      .is('deleted_at', null)
      .gte('entry_date', ymd(since))
      .order('entry_date', { ascending: false });
    if (myAthleteId) q = q.eq('athlete_id', myAthleteId);
    const { data, error } = await q;
    if (error) return { logs: [], error: error.message };
    return {
      logs: (data || []).map(l => ({
        id: l.id,
        athleteId: l.athlete_id,
        athleteName: l.athletes ? l.athletes.name : null,
        date: l.entry_date,
        sessionLogId: l.session_log_id,
        items: Array.isArray(l.items) ? l.items : [],
        notes: l.notes
      })),
      error: null
    };
  } catch (err) { return { logs: [], error: err.message }; }
};

// Coach-side daily nutrition totals (v1.9.27, plan §7.4 / Amendment A15).
// The coach view is deliberately AGGREGATE ONLY: kJ + macronutrients per
// athlete per day, computed server-side from the denormalized items
// snapshots. The view is security_invoker, so nutrition_logs RLS (nl_select)
// still governs who sees which athletes' rows — but no food items, notes or
// scores ever leave the database for a coach page.
export const fetchNutritionDailyTotals = async (days = 14) => {
  try {
    const since = new Date();
    since.setDate(since.getDate() - days);
    const { data, error } = await supabase
      .from('v_athlete_daily_nutrition')
      .select('athlete_id, athlete_name, entry_date, log_count, total_kj, protein_g, carbs_g, fat_g')
      .gte('entry_date', ymd(since))
      .order('entry_date', { ascending: false });
    if (error) return { totals: [], error: error.message };
    return {
      totals: (data || []).map(t => ({
        athleteId: t.athlete_id,
        athleteName: t.athlete_name,
        date: t.entry_date,
        logCount: t.log_count,
        kj: t.total_kj != null ? Number(t.total_kj) : null,
        protein: t.protein_g != null ? Number(t.protein_g) : null,
        carbs: t.carbs_g != null ? Number(t.carbs_g) : null,
        fat: t.fat_g != null ? Number(t.fat_g) : null
      })),
      error: null
    };
  } catch (err) { return { totals: [], error: err.message }; }
};

// ==========================================
// SCHEDULE PIPE (Supabase) — proposals in
// schedule_sessions, completions/manual logs in
// session_logs, linked by session_id.
// Read adapter emits the legacy sheet row shape
// (positional arrays, header first, r[0]..r[16])
// so existing pages keep working unchanged.
// ==========================================
const SCHED_SHEET_HEADER = ['Date','Email','Athlete','Type','Proposed Mins','Proposed RPE','Proposed Load','Actual Mins','Actual RPE','Actual Load','Location','Notes','ID','Attached Program','Log ID','Log Date','Log Type'];

// Resolve an athlete UUID: signed-in user first, then lookup by name
async function resolveAthleteRow(athleteName) {
  if (athleteName) {
    const { data: byName } = await supabase.from('athletes').select('id').ilike('name', athleteName).limit(1);
    if (byName && byName.length > 0) return byName[0].id;
  }
  const { data: { user } } = await supabase.auth.getUser();
  if (user) {
    const { data: mine } = await supabase.from('athletes').select('id').eq('user_id', user.id).maybeSingle();
    if (mine) return mine.id;
  }
  return null;
}

export const deleteScheduleSession = async (sessionId) => {
  try {
    if (!sessionId) return { status: 'Error', message: 'Missing session ID.' };

    // Failsafe check: verify no session_logs exist for this proposal
    const { data: logs } = await supabase
      .from('session_logs')
      .select('id')
      .eq('session_id', sessionId)
      .is('deleted_at', null);

    if (logs && logs.length > 0) {
      return { status: 'Error', message: 'Cannot delete a session that has completed athlete logs.' };
    }

    const { error } = await supabase
      .from('schedule_sessions')
      .delete()
      .eq('id', sessionId);

    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) {
    return { status: 'Error', message: err.message };
  }
};

export const saveScheduleSession = async (payload) => {
  try {
    // --- BRANCH 1: completion of a proposed session ---
    // Authoritative proposal data comes from the DB row, not the client.
    if (payload.sessionId) {
      const { data: prop, error: propErr } = await supabase
        .from('schedule_sessions')
        .select('id, athlete_id, team_id, date, session_type, location')
        .eq('id', payload.sessionId)
        .maybeSingle();
      if (propErr) return { status: 'Error', message: propErr.message };
      if (!prop) return { status: 'Error', message: 'Proposed session not found' };

      const actualMins = parseInt(payload.actualMins) || 0;
      const actualRpe = parseInt(payload.actualRpe) || 0;
      // Record completion on the actual execution date (payload.date) if provided,
      // defaulting to today's date so load reflects when the athlete physically performed it.
      const actualDate = payload.date || new Date().toISOString().split('T')[0];

      // NOTE: actual_load is a GENERATED column in session_logs — never insert it;
      // the database computes it from actual_mins × actual_rpe automatically.
      const { error } = await supabase.from('session_logs').insert({
        session_id: prop.id,
        athlete_id: prop.athlete_id,
        team_id: prop.team_id,
        session_type: prop.session_type,
        date: actualDate,
        actual_mins: actualMins,
        actual_rpe: actualRpe,
        location: payload.location || prop.location || '',
        notes: payload.notes || '',
        audit_mode: payload.auditMode || null,
        audit_notes: null
      });

      if (error) return { status: 'Error', message: error.message };
      return { status: 'Success' };
    }

    // --- BRANCH 2: coach proposal (proposedMins > 0) ---
    if (parseInt(payload.proposedMins) > 0) {
      const athleteId = await resolveAthleteRow(payload.athlete);
      if (!athleteId) return { status: 'Error', message: 'Athlete not found: ' + payload.athlete };

      const proposedMins = parseInt(payload.proposedMins) || 0;
      const proposedRpe = parseInt(payload.proposedRpe) || 0;
      const insertData = {
        athlete_id: athleteId,
        date: payload.date || new Date().toISOString().split('T')[0],
        session_type: payload.type || 'Other',
        proposed_mins: proposedMins,
        proposed_rpe: proposedRpe,
        proposed_load: proposedMins * proposedRpe,
        location: payload.location || '',
        notes: payload.notes || ''
      };
      if (payload.attachedProgramId) insertData.attached_program_id = payload.attachedProgramId;

      const { data: insRow, error } = await supabase.from('schedule_sessions').insert(insertData).select('id').single();
      if (error) return { status: 'Error', message: error.message };

      // --- TRANSIENT ASSIGNMENT ---
      // Attaching a program to a proposed session is a temporary assignment:
      // the athlete can open it in Program Viewer until the session expires
      // (3-day Upcoming rule). expires_at = session date + 4 days mirrors that
      // rule exactly under the RLS check (expires_at > now() with date semantics).
      // Permanent assignments (Program Library) never set expires_at and are untouched.
      if (payload.attachedProgramId) {
        try {
          const { data: { user } } = await supabase.auth.getUser();
          const expiry = new Date(insertData.date);
          expiry.setDate(expiry.getDate() + 4);
          const { error: asgErr } = await supabase.from('assignments').insert({
            athlete_id: athleteId,
            program_id: payload.attachedProgramId,
            assigned_by: user ? user.id : null,
            expires_at: expiry.toISOString().split('T')[0],
            status: 'active',
            source_session_id: insRow.id
          });
          if (asgErr) console.warn('Transient assignment warning:', asgErr.message);
        } catch (asgE) { console.warn('Transient assignment warning:', asgE.message); }
      }
      return { status: 'Success' };
    }

    // --- BRANCH 3: manual log (no proposal) ---
    const athleteId = await resolveAthleteRow(payload.athlete);
    if (!athleteId) return { status: 'Error', message: 'Athlete not found: ' + payload.athlete };

       const actualMins = parseInt(payload.actualMins) || 0;
    const actualRpe = parseInt(payload.actualRpe) || 0;
    // NOTE: actual_load is a GENERATED column — never insert it.
    const { error } = await supabase.from('session_logs').insert({
      session_id: null,
      athlete_id: athleteId,
      session_type: payload.type || 'Other',
      date: payload.date || new Date().toISOString().split('T')[0],
      actual_mins: actualMins,
      actual_rpe: actualRpe,
      location: payload.location || 'Mobile Log',
      notes: payload.notes || ''
    });
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// ==========================================
// DISCREET SESSION EDIT — long-press / right-click on a session card.
// RLS does the ownership check (sl_update / ss_update); the DB audit
// triggers record exactly WHAT changed. actual_load is a GENERATED
// column on session_logs — never written here.
// ==========================================

// Edit an athlete's own completion log (manual logs AND completions of
// proposed sessions — pass the session_logs id, not the proposal id).
export const updateSessionLog = async (logId, fields) => {
  try {
    if (!logId) return { status: 'Error', message: 'Missing log ID.' };
    const patch = {
      audit_mode: 'modified',
      audit_notes: fields.auditNotes || 'Edited by athlete'
    };
    if (fields.date) patch.date = fields.date;
    if (fields.type) patch.session_type = fields.type;
    if (fields.actualMins !== undefined && fields.actualMins !== '') patch.actual_mins = parseInt(fields.actualMins) || 0;
    if (fields.actualRpe !== undefined && fields.actualRpe !== '') patch.actual_rpe = parseInt(fields.actualRpe) || 0;
    if (fields.notes !== undefined) patch.notes = fields.notes;

    const { error } = await supabase.from('session_logs').update(patch).eq('id', logId);
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// Edit a proposed session's planned details (date/type/planned load).
// Works for both coach-authored proposals (athlete correcting what was
// planned) and athlete-authored ones. proposed_load is stored denormalised
// (not generated), so it is recomputed alongside mins × rpe.
export const updateScheduleProposal = async (sessionId, fields) => {
  try {
    if (!sessionId) return { status: 'Error', message: 'Missing session ID.' };
    const patch = {};
    if (fields.date) patch.date = fields.date;
    if (fields.type) patch.session_type = fields.type;
    if (fields.proposedMins !== undefined && fields.proposedMins !== '') {
      patch.proposed_mins = parseInt(fields.proposedMins) || 0;
    }
    if (fields.proposedRpe !== undefined && fields.proposedRpe !== '') {
      patch.proposed_rpe = parseInt(fields.proposedRpe) || 0;
    }
    if (patch.proposed_mins !== undefined || patch.proposed_rpe !== undefined) {
      // S2: a partial edit must not wipe the other factor - read the stored
      // values and merge before recomputing proposed_load. The old code read
      // the (absent) field as 0, so changing only minutes zeroed the load.
      const { data: cur, error: curErr } = await supabase
        .from('schedule_sessions')
        .select('proposed_mins, proposed_rpe')
        .eq('id', sessionId)
        .maybeSingle();
      if (curErr) return { status: 'Error', message: curErr.message };
      if (!cur) return { status: 'Error', message: 'Session not found' };
      const mins = patch.proposed_mins !== undefined ? patch.proposed_mins : (cur.proposed_mins ?? 0);
      const rpe = patch.proposed_rpe !== undefined ? patch.proposed_rpe : (cur.proposed_rpe ?? 0);
      patch.proposed_load = mins * rpe;
    }
    if (fields.notes !== undefined) patch.notes = fields.notes;

    const { error } = await supabase.from('schedule_sessions').update(patch).eq('id', sessionId);
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const fetchSchedule = async (athleteName, email) => {
  try {
    // Paged (SE2): BOTH tables grow every day (proposals plus every logged
    // session in the club). A bare select silently truncates at the 1,000-row
    // cap — sessions would vanish from schedules and the proposal->log merges
    // would start failing once the club crosses the cap.
    const [sessRes, logRes] = await Promise.all([
      pagedSelect(() => supabase.from('schedule_sessions')
        .select('id, date, session_type, proposed_mins, proposed_rpe, proposed_load, location, notes, attached_program_id, programs(name), athletes(name, email)')
        .order('date', { ascending: true })),
      pagedSelect(() => supabase.from('session_logs')
        .select('id, session_id, date, session_type, actual_mins, actual_rpe, actual_load, location, notes, athletes(name, email)')
        .is('deleted_at', null)
        .order('date', { ascending: true }))
    ]);
    if (sessRes.error || logRes.error) return { data: [] };

    const proposals = sessRes.rows || [];
    const logs = logRes.rows || [];

    // Row filter: no args = coach view (everything); otherwise match email OR name
    const matches = (rowEmail, rowName) => {
      if (!athleteName && !email) return true;
      if (email && rowEmail && rowEmail.toLowerCase() === email.toLowerCase()) return true;
      if (athleteName && rowName && rowName.toLowerCase() === athleteName.toLowerCase()) return true;
      return false;
    };

    const rows = [];
    const emit = (r) => {
      const rowName = r.athletes ? r.athletes.name : '';
      const rowEmail = r.athletes ? r.athletes.email : '';
      if (!matches(rowEmail, rowName)) return;
      rows.push([
        r.date ? `${r.date}T00:00:00` : '',
        rowEmail,
        rowName,
        r.session_type || '',
        r.proposed_mins ?? 0,
        r.proposed_rpe ?? 0,
        r.proposed_load ?? 0,
        r.actual_mins ?? 0,
        r.actual_rpe ?? 0,
        r.actual_load ?? 0,
        r.location || '',
        r.notes || '',
        r.row_id || '',
        r.programs ? (r.programs.name || '') : '',
        r.log_id || '',
        r.log_date || '',
        r.log_type || ''
      ]);
    };

    // Proposals — merged with linked completion log if one exists.
    // The proposal row itself is never mutated; the merge is display-only.
    // log_id (col 15) exposes the linked session_logs id for the athlete's
    // discreet edit; r[12] stays the proposal id for the coach tooling.
    proposals.forEach(p => {
      const linked = logs.find(l => l.session_id === p.id) || null;
      emit({
        ...p,
        row_id: p.id,
        log_id: linked ? linked.id : '',
        log_date: linked ? linked.date : '',
        log_type: linked ? linked.session_type : '',
        actual_mins: linked ? linked.actual_mins : null,
        actual_rpe: linked ? linked.actual_rpe : null,
        actual_load: linked ? linked.actual_load : null,
        location: linked ? linked.location : p.location,
        notes: linked ? linked.notes : p.notes
      });
    });

    // Standalone logs — manual entries (and any orphans)
    logs
      .filter(l => !l.session_id || !proposals.some(p => p.id === l.session_id))
      .forEach(l => emit({
        ...l,
        row_id: l.id,
        log_id: l.id,
        log_date: l.date || '',
        log_type: l.session_type || '',
        proposed_mins: null,
        proposed_rpe: null,
        proposed_load: null
      }));

    return { data: [SCHED_SHEET_HEADER, ...rows] };
  } catch { return { data: [] }; }
};

// Programs a coach may attach to a proposed session: the public library
// plus their own private library. RLS already limits the visible set;
// we additionally filter to public OR owned so a coach never attaches
// someone else's private program (e.g. one assigned to them as an athlete).
export const fetchAttachablePrograms = async () => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    // Paged (SE2): same 1,000-row cap discipline as fetchPrograms.
    const { rows, error } = await pagedSelect(() => supabase
      .from('programs')
      .select('id, name, category, privacy, owner_user_id')
      .order('name', { ascending: true }));
    if (error) return { programs: [], error: error.message };

    // S3: prefer the coach's OWN row when the same program name exists from
    // multiple owners - the name-ordered query previously picked whichever
    // same-named row came back first (arbitrary).
    const ownId = user ? user.id : null;
    const byName = {};
    (rows || []).forEach(p => {
      const name = String(p.name || '').trim();
      if (!name) return;
      if (!byName[name]) byName[name] = [];
      byName[name].push(p);
    });
    const list = [];
    Object.keys(byName).sort().forEach(name => {
      const matches = byName[name];
      const own = matches.find(p => p.owner_user_id === ownId);
      const pub = matches.find(p => p.privacy === 'public');
      const chosen = own || pub || matches[0];
      if (chosen.privacy !== 'public' && chosen.owner_user_id !== ownId) return;
      list.push({ id: chosen.id, name, category: chosen.category || '', privacy: chosen.privacy || 'public' });
    });
    return { programs: list, error: null };
  } catch (err) { return { programs: [], error: err.message }; }
};

// Maps medical_entries rows back into the legacy sheet row shape
// (positional arrays, header first) so existing pages keep working.
// Column 11 ('Logged By', v1.10.0) carries the logger's name ONLY when
// someone other than the athlete themself logged the entry — the
// clinical-update trail. The athletes embed must be disambiguated with
// the FK constraint names because medical_entries now holds TWO athlete
// FKs (athlete_id + logged_by).
const MED_SHEET_HEADER = ['Date Logged','Email','Athlete','Body Part','Pain Level','Mechanism','Training Status','Notes','Is Resolved','Date Resolved','Injury Grade','Logged By'];

export const fetchMedicalLogs = async () => {
  try {
    // Paginate past the 1000-row PostgREST cap (same pattern as
    // fetchPrograms/fetchLibrary) - medical history grows unboundedly and
    // a silent truncation would hide older entries from the athlete and
    // their medical staff.
    const PAGE_SIZE = 1000;
    const all = [];
    let from = 0;
    let page;
    do {
      const { data, error } = await supabase
        .from('medical_entries')
        .select('date_logged, body_part, pain_level, mechanism, training_status, notes, is_resolved, date_resolved, injury_grade, logged_by, athletes!medical_entries_athlete_id_fkey(name), logger:athletes!medical_entries_logged_by_fkey(name)')
        .is('deleted_at', null)
        .order('date_logged', { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (error) return { data: [] };
      page = data || [];
      all.push(...page);
      from += PAGE_SIZE;
    } while (page.length === PAGE_SIZE);
    const data = all;
    const rows = (data || []).map(m => {
      const athleteName = m.athletes ? m.athletes.name : '';
      const loggedByName = m.logger ? m.logger.name : '';
      return [
        m.date_logged,
        '',                                     // email column — see note below
        athleteName,
        m.body_part || '',
        m.pain_level ?? '',
        m.mechanism || '',
        m.training_status || '',
        m.notes || '',
        m.is_resolved ? 'Yes' : 'No',
        m.date_resolved || '',
        m.injury_grade ?? '',
        // v1.10.0: staff audit trail — surface WHO logged it when it
        // wasn't the athlete (coach/therapist/club-admin clinical updates).
        loggedByName && loggedByName !== athleteName ? loggedByName : ''
      ];
    });
    return { data: [MED_SHEET_HEADER, ...rows] };
  } catch { return { data: [] }; }
};

export const saveMedicalLog = async (payload) => {
  try {
    // Resolve the athlete: own account first, then lookup by name
    let athleteId = null;
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data: mine } = await supabase.from('athletes').select('id').eq('user_id', user.id).maybeSingle();
      if (mine) athleteId = mine.id;
    }
    if (!athleteId && payload.athlete) {
      const { data: byName } = await supabase.from('athletes').select('id').ilike('name', payload.athlete).limit(1);
      if (byName && byName.length > 0) athleteId = byName[0].id;
    }
    if (!athleteId) return { status: 'Error', message: 'Athlete not found' };

    const isResolved = payload.isResolved === 'Yes';
    const insert = {
      athlete_id: athleteId,
      date_logged: new Date().toISOString().split('T')[0],
      body_part: payload.bodyPart || '',
      pain_level: parseInt(payload.pain) || 0,
      mechanism: payload.mechanism || '',
      training_status: payload.trainingStatus || '',
      notes: payload.notes || '',
      is_resolved: isResolved,
      injury_grade: (payload.injuryGrade !== undefined && payload.injuryGrade !== '') ? parseInt(payload.injuryGrade) : null
    };
    if (isResolved) insert.date_resolved = new Date().toISOString().split('T')[0];

    const { error } = await supabase.from('medical_entries').insert(insert);
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// ==========================================
// EXISTING ENDPOINTS
// ==========================================
// ==========================================
// LOGBOOK PIPES (Supabase) — Wave 1
// Wire shapes replicated exactly from the
// Apps Script handlers (v9.2-edit-audit).
// ==========================================

export const fetchLogbookByAthlete = async (athleteName) => {
  try {
    const athleteId = await resolveAthleteRow(athleteName);
    if (!athleteId) return { status: "Success", count: 0, data: [] };
    // Paged (SE2): the athlete's training history grows every session — a
    // bare select silently truncates at the 1,000-row cap, which would
    // corrupt History Vault, target recall and coach volume math.
    const { rows: logRows, error } = await pagedSelect(() => supabase
      .from('logbook_entries')
      // select * so the read works whether or not the v1.14.0 metric
      // columns have been added yet (missing keys map to null).
      .select('*, exercises(exercise_name), programs(name)') // CHANGED
      .eq('athlete_id', athleteId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false }));
    if (error) return { status: "Error", data: [] };
    const rows = (logRows || []).map(r => ({
      date: r.created_at,
      prog: r.programs ? r.programs.name : '',
      ex: r.exercises ? r.exercises.exercise_name : '', // CHANGED
      // Nulls are preserved so the UI can show an em dash for a value that
      // was never captured - zeros must mean a genuine zero.
      intensity: r.intensity_pct ?? null,
      wt: r.metric_value ?? null,
      reps: r.reps ?? null,
      timeS: r.metric_time_s ?? null,
      distM: r.metric_dist_m ?? null
    }));
    return { status: "Success", count: rows.length, data: rows };
  } catch { return { status: "Error", data: [] }; }
};
export const getLogbookByAthlete = fetchLogbookByAthlete;

export const getLatestMaxes = async (athleteName) => {
  try {
    const athleteId = await resolveAthleteRow(athleteName);
    if (!athleteId) return { status: "Success", count: 0, maxes: {} };
    // Paged (SE2): athlete_maxes grows with every recorded 1RM — same cap
    // discipline as every other growing read.
    const { rows: maxRows, error } = await pagedSelect(() => supabase
      .from('athlete_maxes')
      .select('date, one_rm_kg, exercises(exercise_name)') // CHANGED
      .eq('athlete_id', athleteId)
      .is('deleted_at', null)
      .order('date', { ascending: false }));
    if (error) return { status: "Error", maxes: {} };
    const maxes = {};
    for (const row of maxRows || []) {
      const exercise = row.exercises ? row.exercises.exercise_name : null; // CHANGED
      const val = Number(row.one_rm_kg) || 0;
      if (exercise && val > 0 && !maxes[exercise]) maxes[exercise] = val;
    }
    return { status: "Success", count: Object.keys(maxes).length, maxes: maxes };
  } catch { return { status: "Error", maxes: {} }; }
};

// Manually save a 1RM value for an athlete/exercise (coach or athlete entry).
// Inserts a new dated row — the newest row per exercise wins in getLatestMaxes,
// so history is preserved. RLS already permits coach/athlete writes.
export const saveAthleteMax = async (athleteName, exerciseName, oneRmKg, date) => {
  try {
    const athleteId = await resolveAthleteRow(athleteName);
    if (!athleteId) return { status: 'Error', message: 'Athlete not found' };
    const val = parseFloat(oneRmKg);
    if (!Number.isFinite(val) || val <= 0) return { status: 'Error', message: 'Please enter a valid 1RM value.' };
    const { data: exRow, error: exErr } = await supabase
      .from('exercises').select('id').ilike('exercise_name', exerciseName).limit(1);
    if (exErr) return { status: 'Error', message: exErr.message };
    if (!exRow || exRow.length === 0) return { status: 'Error', message: 'Exercise not found.' };
    const { error } = await supabase.from('athlete_maxes').insert({
      athlete_id: athleteId,
      exercise_id: exRow[0].id,
      date: date || new Date().toISOString().split('T')[0],
      one_rm_kg: Math.round(val * 10) / 10
    });
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// ---- Body data (v1.9.5): athlete profile + dated body weights ----
// sex/birth_year/height_cm live on the athletes row (athlete-settable —
// the admin-field protection trigger only guards role/primary_club_id);
// weights live in body_measurements (each entry a dated row, newest wins).
// Both feed the BMR-based energy balance on the nutrition page. RLS
// (bm_select) lets coaches of the athlete's teams read weights; the
// profile is athlete-owned and only ever written by the athlete here.

export const fetchAthleteBodyData = async (athleteName) => {
  try {
    const athleteId = await resolveAthleteRow(athleteName);
    if (!athleteId) return { status: 'Error', message: 'Athlete not found' };
    const [{ data: prof, error: profErr }, { data: wt, error: wtErr }] = await Promise.all([
      supabase.from('athletes').select('sex, birth_year, height_cm').eq('id', athleteId).maybeSingle(),
      supabase.from('body_measurements').select('weight_kg, entry_date')
        .eq('athlete_id', athleteId).is('deleted_at', null)
        .order('entry_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(1)
    ]);
    if (profErr) return { status: 'Error', message: profErr.message };
    if (wtErr) return { status: 'Error', message: wtErr.message };
    const w = (wt || [])[0] || null;
    return {
      status: 'Success',
      sex: prof?.sex ?? null,
      birthYear: prof?.birth_year ?? null,
      heightCm: prof?.height_cm != null ? Number(prof.height_cm) : null,
      weightKg: w ? Number(w.weight_kg) : null,
      weightDate: w ? w.entry_date : null
    };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const saveAthleteProfile = async (athleteName, profile) => {
  try {
    const athleteId = await resolveAthleteRow(athleteName);
    if (!athleteId) return { status: 'Error', message: 'Athlete not found' };
    const upd = {};
    if (profile.sex != null) upd.sex = profile.sex;
    if (profile.birthYear != null) upd.birth_year = profile.birthYear;
    if (profile.heightCm != null) upd.height_cm = profile.heightCm;
    if (Object.keys(upd).length === 0) return { status: 'Success' };
    const { error } = await supabase.from('athletes').update(upd).eq('id', athleteId);
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const saveBodyWeight = async (athleteName, kg, date) => {
  try {
    const athleteId = await resolveAthleteRow(athleteName);
    if (!athleteId) return { status: 'Error', message: 'Athlete not found' };
    const val = parseFloat(kg);
    if (!Number.isFinite(val) || val <= 0 || val >= 500) return { status: 'Error', message: 'Please enter a valid body weight in kg.' };
    const { error } = await supabase.from('body_measurements').insert({
      athlete_id: athleteId,
      weight_kg: Math.round(val * 10) / 10,
      entry_date: date || new Date().toISOString().split('T')[0]
    });
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// ---- Today's training (v1.9.7): actuals for the energy balance card ----
// session_logs rows for the athlete on today's local calendar date. RLS lets
// the athlete read their own rows; actual_load is a generated column
// (actual_mins × actual_rpe) and is never written here.
export const fetchTodayTraining = async (athleteName) => {
  try {
    const athleteId = await resolveAthleteRow(athleteName);
    if (!athleteId) return { sessions: [] };
    const today = ymd(new Date());
    const { data, error } = await supabase.from('session_logs')
      .select('id, session_type, actual_mins, actual_rpe, actual_load')
      .eq('athlete_id', athleteId)
      .eq('date', today)
      .is('deleted_at', null)
      .order('created_at', { ascending: true });
    if (error) return { sessions: [] };
    return {
      sessions: (data || []).map(s => ({
        id: s.id,
        sessionType: s.session_type || 'Session',
        actualMins: s.actual_mins ?? 0,
        actualRpe: s.actual_rpe ?? 0,
        actualLoad: s.actual_load ?? 0
      }))
    };
  } catch { return { sessions: [] }; }
};

// ---- Planned fueling (v1.9.13): today + tomorrow proposals for the
// "Fuel ahead" card and the Energy balance planned fallback. Reads
// schedule_sessions (proposed_mins / proposed_rpe) for the athlete's next
// two calendar days and flags which plans already have a linked completion
// in session_logs (session_id), so the card can show "✓ logged". RLS lets
// the athlete read their own proposals; no server rollups — the client
// applies the same RPE→MET math as the actuals.
export const fetchPlannedSessions = async (athleteName) => {
  try {
    const athleteId = await resolveAthleteRow(athleteName);
    if (!athleteId) return { sessions: [] };
    const today = ymd(new Date());
    const tmrw = new Date();
    tmrw.setDate(tmrw.getDate() + 1);
    const window = [today, ymd(tmrw)];
    const [sessRes, logRes] = await Promise.all([
      supabase.from('schedule_sessions')
        .select('id, date, session_type, proposed_mins, proposed_rpe')
        .eq('athlete_id', athleteId)
        .in('date', window)
        .order('date', { ascending: true }),
      supabase.from('session_logs')
        .select('id, session_id')
        .eq('athlete_id', athleteId)
        .in('date', window)
        .is('deleted_at', null)
    ]);
    if (sessRes.error) return { sessions: [] };
    const logs = logRes.data || [];
    return {
      today,
      tomorrow: ymd(tmrw),
      sessions: (sessRes.data || []).map(s => ({
        id: s.id,
        date: s.date,
        sessionType: s.session_type || 'Session',
        plannedMins: s.proposed_mins ?? 0,
        plannedRpe: s.proposed_rpe ?? 0,
        hasLog: logs.some(l => l.session_id === s.id)
      }))
    };
  } catch { return { sessions: [] }; }
};

export const getLastLoggedWeight = async (athleteName, exerciseName) => {
  try {
    const athleteId = await resolveAthleteRow(athleteName);
    if (!athleteId) return { status: "NotFound" };
    const { data: exRow } = await supabase
      .from('exercises').select('id').ilike('exercise_name', exerciseName).limit(1); // CHANGED
    if (!exRow || exRow.length === 0) return { status: "NotFound" };
    const { data, error } = await supabase
      .from('logbook_entries')
      .select('created_at, intensity_pct, metric_value, reps, programs(name)')
      .eq('athlete_id', athleteId)
      .eq('exercise_id', exRow[0].id)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(1);
    if (error || !data || data.length === 0) return { status: "NotFound" };
    const r = data[0];
    return {
      status: "Success",
      date: r.created_at,
      program: r.programs ? r.programs.name : '',
      exercise: exerciseName,
      intensity: Number(r.intensity_pct) || 0,
      weight: Number(r.metric_value) || 0,
      reps: r.reps ?? 0
    };
  } catch { return { status: "NotFound" }; }
};

// Fixed to accept both object syntax and standard arguments to prevent crashes
// v1.10.1: REAL signup row creation — this was a stub returning Success
// (Google-Sheets era leftover), so new signups got an auth user but NO
// athletes row: invisible to every admin screen and unmatchable by the
// Paddle webhook. RLS permits self-inserts (athletes_insert: user_id =
// auth.uid(), no club, athlete role) — this call now actually writes it.
export const createAthlete = async ({ email, name, requestedClubId = null, requestedTeamId = null }) => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { status: 'Error', message: 'Not signed in' };
    // v1.15.0: request fields are only set when provided — the upsert on
    // conflict updates every listed column, so sending nulls could wipe an
    // existing pending club/team request on a re-run.
    const row = {
      user_id: user.id,
      name: name || email.split('@')[0],
      email: email.toLowerCase().trim(),
      role: 'athlete'
    };
    if (requestedClubId) row.requested_club_id = requestedClubId;
    if (requestedTeamId) row.requested_team_id = requestedTeamId;
    const { error } = await supabase.from('athletes').upsert(row, { onConflict: 'user_id' });
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const getAthleteByEmail = async (email) => {
  try {
    if (!email) return { status: 'NotFound' };
    const lowerEmail = String(email).toLowerCase().trim();

    // Query public.athletes directly using auth.uid() OR matching email
    const { data: { user } } = await supabase.auth.getUser();

    let athQuery = supabase
      .from('athletes')
      .select('id, name, role, email, user_id, coach_user_id, athlete_team_memberships(active_pods), assignments(status, expires_at, programs(name))');

    if (user && user.id) {
      athQuery = athQuery.or(`user_id.eq.${user.id},email.ilike.${lowerEmail}`);
    } else {
      athQuery = athQuery.ilike('email', lowerEmail);
    }

    const { data: athRow, error: athErr } = await athQuery.limit(1);

    if (!athErr && athRow && athRow.length > 0) {
      const a = athRow[0];
      const role = a.role || 'athlete';

      let coachEmail = '';
      if (a.coach_user_id) {
        const { data: coachRow } = await supabase
          .from('athletes')
          .select('email')
          .eq('user_id', a.coach_user_id)
          .limit(1);
        if (coachRow && coachRow.length > 0) coachEmail = coachRow[0].email || '';
      }

      // Real pods from athlete_team_memberships. v1.5.0: no default —
      // purchased pods are unioned separately via fetchMyPods().
      let pods = '';
      if (a.athlete_team_memberships && a.athlete_team_memberships.length > 0) {
        const p = a.athlete_team_memberships[0].active_pods;
        if (p && p.length > 0) pods = p.join(', ');
      }

      // Real program assignment from assignments relation (names for
      // display + ids for unambiguous matching, v1.14.2)
      let programAssignment = '';
      let programIds = '';
      if (a.assignments && a.assignments.length > 0) {
        const activeAsg = a.assignments
          .filter(asg => asg.status === 'active' && asg.programs
            && (!asg.expires_at || new Date(asg.expires_at).getTime() > Date.now()));
        programAssignment = activeAsg.map(asg => asg.programs.name).join(', ');
        programIds = activeAsg.map(asg => asg.program_id).join(', ');
      }

      return {
        status: 'Success',
        name: a.name,
        athleteName: a.name,
        role,
        coachEmail,
        headers: ['Name', 'Role', 'PrimaryClub', 'CoachName', 'C4', 'C5', 'C6', 'C7', 'C8', 'Email', 'C10', 'Active Pods', 'Program Assignment', 'Program IDs'],
        rowData: [a.name, role, '', coachEmail, '', '', '', '', '', a.email, '', pods, programAssignment, programIds]
      };
    }

    return { status: 'NotFound' };
  } catch (err) {
    return { status: 'Error', message: err.message };
  }
};

export const saveSession = async (payload) => {
  try {
    // Session RPE is NOT NULL with a CHECK (1-10) constraint in the database.
    // The old code defaulted a missing RPE to 0 — which used to write a junk
    // zero-load row and now hard-fails the whole save with
    // session_logs_actual_rpe_check. Validate up front so the athlete gets a
    // friendly message instead of a raw constraint error.
    const actualMins = parseInt(payload.duration) || 0;
    const actualRpe = parseInt(payload.rpe) || 0;
    if (actualRpe < 1 || actualRpe > 10) {
      return { status: 'Error', message: 'Session RPE must be between 1 and 10.' };
    }

    // Completed FROM a proposed session (paperclip entry): the proposal row is
    // the authority — attach the log to it via session_id so the schedule
    // entry flips to "Actual" and the DB trigger archives the transient
    // assignment. Otherwise this is a plain save resolved by athlete name.
    let athleteId;
    let sessionRow;
    if (payload.sessionId) {
      const { data: prop, error: propErr } = await supabase
        .from('schedule_sessions')
        .select('id, athlete_id, team_id, session_type, location')
        .eq('id', payload.sessionId)
        .maybeSingle();
      if (propErr) return { status: 'Error', message: propErr.message };
      if (!prop) return { status: 'Error', message: 'Proposed session not found' };
      // Idempotency guard (SE3): re-completing the same proposal (e.g.
      // re-opening the paperclip link after a completed save) would insert a
      // SECOND session_logs row linked to the same session — double-counted
      // load plus a duplicate set of logbook entries. Nothing in the DB
      // prevents it (no unique constraint on session_id), so check here.
      const { data: priorLog } = await supabase
        .from('session_logs')
        .select('id')
        .eq('session_id', payload.sessionId)
        .is('deleted_at', null)
        .limit(1);
      if (priorLog && priorLog.length > 0) {
        return { status: 'Error', message: 'This session has already been logged. Correct the actuals by long-pressing the session card on your schedule.' };
      }
      athleteId = prop.athlete_id;
      // NOTE: actual_load is a GENERATED column in session_logs — never
      // insert it; the database computes it from actual_mins × actual_rpe.
      sessionRow = {
        session_id: prop.id,
        athlete_id: prop.athlete_id,
        team_id: prop.team_id,  // schema: team_id required when session_id is set
        session_type: prop.session_type,
        date: payload.date || new Date().toISOString().split('T')[0],
        actual_mins: actualMins,
        actual_rpe: actualRpe,
        location: payload.location || prop.location || '',
        notes: payload.notes || '',
        audit_mode: payload.auditMode || null,
        audit_notes: null
      };
    } else {
      const { data: byName } = await supabase.from('athletes').select('id').ilike('name', payload.athlete).limit(1);
      if (!byName || byName.length === 0) return { status: 'Error', message: 'Athlete not found' };
      athleteId = byName[0].id;
      // NOTE: actual_load is a GENERATED column in session_logs — never insert it.
      sessionRow = {
        session_id: null,
        athlete_id: athleteId,
        session_type: payload.type || 'Gym Workout',
        date: payload.date || new Date().toISOString().split('T')[0],
        actual_mins: actualMins,
        actual_rpe: actualRpe,
        location: payload.location,
        notes: payload.notes || ''
      };
    }

    // Resolve the exercise library BEFORE the session row is written: a
    // library fetch failure must abort the save loudly (nothing written)
    // instead of logging a session whose every exercise was silently dropped.
    // v1.14.3 (SE1): this fetch used to be a bare .select() AFTER the session
    // insert — PostgREST caps every response at 1,000 rows and the exercises
    // table holds 3,000+, so the name->id map was silently truncated (and
    // under the athlete's JWT the ex_select RLS policy narrows it further).
    // Every exercise outside that window failed the exact-name match and was
    // dropped from the logbook with only a warning — "not found in the
    // exercise library" for the athlete's WHOLE program. Same truncation
    // resolveProgramExercises fixed for the builder save path; paginate
    // identically here and resolve through a lowercase map.
    let exByName = null;
    let progByName = null;
    if (payload.sets && payload.sets.length > 0) {
      const { all: exRows, error: exFetchErr } = await fetchAllExercises();
      if (exFetchErr) return { status: 'Error', message: `Could not load exercise library: ${exFetchErr}` };
      exByName = {};
      (exRows || []).forEach(e => { exByName[String(e.exercise_name || '').toLowerCase()] = e; });
      // The same 1,000-row cap applies to programs — paginate the same way so
      // this lookup can never silently truncate either.
      const PROG_PAGE_SIZE = 1000;
      progByName = {};
      let progFrom = 0;
      for (;;) {
        const { data: progPage, error: progErr } = await supabase
          .from('programs')
          .select('id, name')
          .range(progFrom, progFrom + PROG_PAGE_SIZE - 1);
        if (progErr) return { status: 'Error', message: `Could not load programs: ${progErr.message}` };
        (progPage || []).forEach(p => {
          const key = String(p.name || '').toLowerCase();
          if (key && !progByName[key]) progByName[key] = p;
        });
        if (!progPage || progPage.length < PROG_PAGE_SIZE) break;
        progFrom += PROG_PAGE_SIZE;
      }
    }

    const { error: sErr } = await supabase.from('session_logs').insert(sessionRow).select('id').single();
    if (sErr) return { status: 'Error', message: sErr.message };

    let saveWarnings = null;
    if (payload.sets && payload.sets.length > 0) {
      const logbookInserts = [];
      const unmatchedExercises = [];

      for (const set of payload.sets) {
        const exRow = exByName[(set.exercise || '').toLowerCase()];
        const progRow = progByName[(set.program || '').toLowerCase()];
        
        // Never silently drop an exercise: track it so the caller can
        // tell the athlete and coach exactly what failed to resolve.
        if (!exRow) { unmatchedExercises.push(set.exercise); continue; }
        
        logbookInserts.push({
          athlete_id: athleteId,
          date: payload.date || new Date().toISOString().split('T')[0],
          program_id: progRow ? progRow.id : null,
          exercise_id: exRow.id,
          intensity_pct: parseInt(set.intensity) || null,
          // metric_value is weight only: a set with no weight logs NULL (shown
          // as an em dash), never a fabricated 0. Time and distance actuals
          // land in their own columns - athlete value first, prescribed
          // target as fallback (already resolved by the caller).
          metric_value: parseFloat(set.weight) || null,
          reps: parseInt(set.reps) || null,
          metric_time_s: parseFloat(set.time) || null,
          metric_dist_m: parseFloat(set.dist) || null
        });
      }

      if (logbookInserts.length > 0) {
        let lbErr = null;
        { const { error } = await supabase.from('logbook_entries').insert(logbookInserts); lbErr = error; }
        // Deployment-order safety: if the metric_time_s / metric_dist_m
        // columns have not been added yet (logbook_metric_types_v1.14.0.sql),
        // retry the insert without them rather than failing the whole save.
        if (lbErr && /metric_time_s|metric_dist_m/.test(lbErr.message)) {
          const retryRows = logbookInserts.map(({ metric_time_s, metric_dist_m, ...rest }) => rest);
          const { error } = await supabase.from('logbook_entries').insert(retryRows);
          lbErr = error;
        }
        if (lbErr) return { status: 'Error', message: lbErr.message };
      }
      // Non-fatal: unmatched exercises surface as a warning without skipping
      // the rest of the save - the 1RM auto-capture below still runs.
      if (unmatchedExercises.length > 0) {
        saveWarnings = ['Not found in the exercise library: ' + [...new Set(unmatchedExercises)].join(', ')];
      }

      // === 1RM AUTO-CAPTURE (Epley, direction A) — batched (v1.14.3, SE1) ===
      // Only sets prescribed at 100% intensity may write a 1RM:
      // est1RM = weight x (1 + 0.0333 x reps). Sub-max sets (80/90/95%)
      // never touch the max. Saved only when it beats the athlete's
      // current latest 1RM for that exercise (protects coach-entered maxes).
      // The old loop did a maxes SELECT + INSERT PER SET — a full-body
      // program meant 40+ sequential round-trips and a save that looked
      // jammed on mobile latency. Now the best estimate per exercise is
      // computed in memory, then ONE maxes read + ONE bulk insert. Same end
      // state: the strongest 100% set per exercise wins.
      try {
        const bestByEx = {};
        for (const s of payload.sets) {
          const pct = parseFloat(String(s.intensity || '').replace('%', ''));
          if (pct !== 100 || !(parseFloat(s.weight) > 0)) continue;
          const exRow = exByName[(s.exercise || '').toLowerCase()];
          if (!exRow) continue;
          const repsNum = parseFloat(String(s.reps)) || 0;
          if (repsNum <= 0) continue;
          const est1RM = parseFloat(s.weight) * (1 + 0.0333 * repsNum);
          if (!bestByEx[exRow.id] || est1RM > bestByEx[exRow.id].est) {
            bestByEx[exRow.id] = { exId: exRow.id, est: est1RM };
          }
        }
        const capIds = Object.keys(bestByEx);
        if (capIds.length > 0) {
          const { data: curMaxes } = await supabase
            .from('athlete_maxes')
            .select('exercise_id, one_rm_kg')
            .eq('athlete_id', athleteId)
            .in('exercise_id', capIds)
            .is('deleted_at', null)
            .order('date', { ascending: false });
          const curByEx = {};
          (curMaxes || []).forEach(m => {
            if (!(m.exercise_id in curByEx)) curByEx[m.exercise_id] = Number(m.one_rm_kg) || 0;
          });
          const maxDate = payload.date || new Date().toISOString().split('T')[0];
          const maxInserts = capIds
            .filter(id => bestByEx[id].est > (curByEx[id] || 0))
            .map(id => ({
              athlete_id: athleteId,
              exercise_id: bestByEx[id].exId,
              date: maxDate,
              one_rm_kg: Math.round(bestByEx[id].est * 10) / 10
            }));
          if (maxInserts.length > 0) await supabase.from('athlete_maxes').insert(maxInserts);
        }
      } catch (maxErr) { console.warn('1RM auto-capture skipped:', maxErr); }
    }

    return saveWarnings ? { status: 'Success', warnings: saveWarnings } : { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export async function fetchExerciseLibrary() {
  const { library } = await fetchLibrary();
  const lib = [];
  const rawLibrary = library || [];
  for (let i = 1; i < rawLibrary.length; i++) {
    const row = rawLibrary[i];
    const name = String(row[0] || '').trim();
    const url = String(row[1] || '').trim();
    const muscle = (row[2] && String(row[2]).trim()) ? String(row[2]).trim() : 'Other';
    const formula = (row[3] && String(row[3]).trim()) ? String(row[3]).trim().toLowerCase() : '';
    const ownerEmail = (row[5] && String(row[5]).trim()) ? String(row[5]).trim() : '';
    if (!name) continue;
    lib.push({ name, muscle, rawUrl: url, formula, isEpley: formula === 'yes' || formula === 'weight', ownerEmail });
  }
  return lib;
}

export const deleteProgram = async (programName) => {
  try {
    const { error } = await supabase.from('programs').delete().eq('name', programName);
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};


// PostgREST caps each request at 1000 rows regardless of the range requested,
// so paginate until a page comes back short — the same pattern fetchLibrary
// uses. Returns the full name→id map over the whole exercises table.
const fetchAllExercises = async () => {
  const PAGE_SIZE = 1000;
  const all = [];
  let from = 0;
  let page;
  do {
    const { data, error } = await supabase
      .from('exercises')
      .select('id, exercise_name')
      .order('exercise_name', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) return { error: error.message };
    page = data || [];
    all.push(...page);
    from += PAGE_SIZE;
  } while (page.length === PAGE_SIZE);
  return { all };
};

// Resolve every draft exercise name against the FULL exercise library.
// Returns { exMap, missing, error }. A missing name is a FATAL save
// condition: the old code fetched the exercises table without pagination
// (PostgREST caps at 1000 rows — the table holds 3,000+) and silently
// skipped any exercise whose id wasn't in the truncated map (`if (!exId)
// continue`), which is how programs saved incomplete with no error shown.
const resolveProgramExercises = async (programRows) => {
  const { all, error } = await fetchAllExercises();
  if (error) return { exMap: {}, missing: [], error };
  const exMap = {};
  (all || []).forEach(e => { exMap[e.exercise_name.toLowerCase()] = e.id; });
  const missing = [];
  for (const r of programRows) {
    const exName = (r[3] || '').trim();
    if (exName && !exMap[exName.toLowerCase()]) missing.push(exName);
  }
  return { exMap, missing };
};
// Shared insert pipe for program_exercises rows, used by both
// saveFullProgram (brand-new program) and updateProgram (edit in place).
// Throws on an unresolved exercise or an insert failure so the caller's
// try/catch turns it into a loud, visible error — never a silent
// half-saved program.
const insertProgramExercises = async (progIds, programRows, exMap) => {
  const peInserts = [];
  for (const progId of progIds) {
    let sortOrder = 0;
    for (const r of programRows) {
      const exName = (r[3] || '').trim();
      if (!exName) continue;
      const exId = exMap[exName.toLowerCase()];
      // Every name was validated above, so exId must exist — an unknown id
      // here is a code bug, not a data condition, so let it throw rather
      // than silently skip the row (the old silent-drop behaviour).
      if (!exId) throw new Error(`Exercise not found in library: ${exName}`);

      let adv = {};
      try { adv = typeof r[13] === 'string' ? JSON.parse(r[13]) : (r[13] || {}); } catch { /* ignore */ }

      peInserts.push({
        program_id: progId,
        exercise_id: exId,
        sort_order: sortOrder++,
        sets: parseInt(r[4]) || null,
        reps: r[5] || '',
        intensity_pct: parseInt(r[6]) || null,
        tempo: r[7] || '',
        rest: r[8] || '',
        phase: r[2] || 'Work Block',
        advanced: adv,
        notes: ''
      });
    }
  }

  if (peInserts.length > 0) {
    const { error } = await supabase.from('program_exercises').insert(peInserts);
    if (error) throw new Error(error.message);
  }
};

// Builds the jsonb exercise payload shared by the atomic save RPCs
// (program_atomic_save_v1.14.1.sql). Corrupt advanced JSON degrades to an
// empty object and is reported in warnings - config loss is never silent.
const buildExercisePayload = (programRows, exMap) => {
  const payload = [];
  const warnings = [];
  let sortOrder = 0;
  for (const r of programRows) {
    const exName = (r[3] || '').trim();
    if (!exName) continue;
    const exId = exMap[exName.toLowerCase()];
    if (!exId) throw new Error(`Exercise not found in library: ${exName}`);
    let adv = {};
    try { adv = typeof r[13] === 'string' ? JSON.parse(r[13]) : (r[13] || {}); }
    catch { adv = {}; warnings.push(`Corrupt advanced settings ignored for: ${exName}`); }
    payload.push({
      exercise_id: exId,
      sort_order: sortOrder++,
      sets: parseInt(r[4]) || null,
      reps: r[5] || '',
      intensity_pct: parseInt(r[6]) || null,
      tempo: r[7] || '',
      rest: r[8] || '',
      phase: r[2] || 'Work Block',
      advanced: adv
    });
  }
  return { payload, warnings };
};

// PostgREST wording for a missing RPC - used to decide whether to fall back
// to the legacy client-side save path on databases without v1.14.1 applied.
const isMissingRpcError = (message) =>
  /could not find the function|schema cache|does not exist/i.test(message || '');

export const saveFullProgram = async (programRows) => {
  try {
    if (!programRows || programRows.length === 0) return { status: 'Error', message: 'No rows provided' };

    const { data: { user } } = await supabase.auth.getUser();

    // Resolve every exercise BEFORE creating the program row. Fail LOUDLY
    // if any draft exercise is unknown — never silently drop a movement.
    const { exMap, missing, error: exErr } = await resolveProgramExercises(programRows);
    if (exErr) return { status: 'Error', message: `Could not load exercise library: ${exErr}` };
    if (missing.length > 0) {
      return { status: 'Error', message: `Exercise not found in library: ${[...new Set(missing)].join(', ')}` };
    }

    const firstRow = programRows[0];
    const progName = firstRow[0];
    const cat = firstRow[1] || 'Gym Workout';
    const notes = firstRow[9] || '';
    const privacy = (firstRow[10] || 'PUBLIC').toLowerCase();
    const mediaUrl = firstRow[12] || '';

    const { payload, warnings } = buildExercisePayload(programRows, exMap);

    // Atomic path (v1.14.1): program + exercises in ONE transaction - a
    // failure can no longer leave an orphaned empty program behind.
    try {
      const { error: rpcErr } = await supabase.rpc('save_program_atomic', {
        p_name: progName, p_category: cat, p_privacy: privacy,
        p_notes: notes, p_media_url: mediaUrl, p_exercises: payload
      });
      if (rpcErr) throw new Error(rpcErr.message);
      return { status: 'Success', warnings };
    } catch (rpcE) {
      if (!isMissingRpcError(rpcE.message)) {
        return { status: 'Error', message: rpcE.message };
      }
      // else: RPC not installed yet - fall through to the legacy path.
    }

    // Legacy fallback path (pre-v1.14.1 database).
    const { data: prog, error: pErr } = await supabase.from('programs').insert({
      name: progName,
      category: cat,
      privacy: privacy,
      notes: notes,
      media_url: mediaUrl,
      owner_user_id: user ? user.id : null
    }).select('id').single();

    if (pErr) return { status: 'Error', message: pErr.message };

    await insertProgramExercises([prog.id], programRows, exMap);

    return { status: 'Success', warnings };
  } catch (err) {
    return { status: 'Error', message: err.message };
  }
};

export const assignProgramBulk = async (athleteRows, programAssignment) => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    
    // Front end passes an array of row indices from the athletes table
    const { athletes: allAthletesRaw } = await fetchAthletes();
    const athleteNamesToAssign = [];
    athleteRows.forEach(rowIdx => {
      if (allAthletesRaw[rowIdx] && allAthletesRaw[rowIdx][0]) {
        athleteNamesToAssign.push(allAthletesRaw[rowIdx][0]);
      }
    });

    // Paged (SE2): club-wide roster read — same cap discipline as
    // fetchAthletes; a bare select would silently truncate at 1,000 rows and
    // assignments for athletes past the cap would silently no-op.
    const { rows: athletes, error: athErr } = await pagedSelect(() =>
      supabase.from('athletes').select('id, name'));
    const programNames = programAssignment.split(',').map(s => s.trim()).filter(Boolean);
    const { data: programs, error: progErr } = await supabase
      .from('programs').select('id, name, privacy, owner_user_id').in('name', programNames);
    if (progErr) return { status: 'Error', message: progErr.message };
    if (athErr) return { status: 'Error', message: athErr.message };

    if (!athletes || !programs) return { status: 'Error', message: 'Missing data' };
    
    const athleteIds = athletes.filter(a => athleteNamesToAssign.includes(a.name)).map(a => a.id);

    // v1.14.1: resolve same-named programs deterministically - the assigning
    // coach's OWN program wins; otherwise ONE public template. Matching by
    // name alone fanned a single assignment out to every same-named program
    // (two coaches can legitimately own a program with the same name when
    // both built from a public template), giving the athlete duplicates.
    const programIds = [];
    for (const pname of programNames) {
      const matches = (programs || []).filter(p => p.name === pname);
      if (matches.length === 0) continue;
      const own = matches.find(p => user && p.owner_user_id === user.id);
      const pub = matches.find(p => (p.privacy || '').toLowerCase() === 'public');
      const chosen = own || pub || matches[0];
      if (!programIds.includes(chosen.id)) programIds.push(chosen.id);
    }

    // v1.14.2: skip pairs that are already actively assigned - assigning the
    // same program twice no longer creates duplicate active rows.
    let existingPairs = new Set();
    if (athleteIds.length > 0 && programIds.length > 0) {
      const { data: activeRows } = await supabase.from('assignments')
        .select('athlete_id, program_id')
        .eq('status', 'active')
        .in('athlete_id', athleteIds)
        .in('program_id', programIds);
      existingPairs = new Set((activeRows || []).map(r => r.athlete_id + '|' + r.program_id));
    }

    const inserts = [];
    for (const athId of athleteIds) {
      for (const progId of programIds) {
        if (existingPairs.has(athId + '|' + progId)) continue;
        inserts.push({
          athlete_id: athId,
          program_id: progId,
          assigned_by: user ? user.id : null,
          status: 'active'
        });
      }
    }

    if (inserts.length > 0) {
      const { error } = await supabase.from('assignments').insert(inserts);
      if (error) return { status: 'Error', message: error.message };
    }

    return { status: 'Success', rowsUpdated: athleteIds.length };
  } catch (err) { return { status: 'Error', message: err.message }; }
};
export const assignProgramToAthletes = assignProgramBulk; 

export const addExerciseToLibrary = async (exerciseData) => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    let metricType = null;
    if (exerciseData.formula === 'yes' || exerciseData.formula === 'weight') metricType = 'weight';
    else if (exerciseData.formula === 'time') metricType = 'time';
    else if (exerciseData.formula === 'distance') metricType = 'distance';
    else if (exerciseData.formula === 'reps_only') metricType = null; // no formula; the DB allows null|weight|time|distance only

    // E1: block duplicate names BEFORE inserting. The program builder
    // resolves exercises by lowercase name, so two same-named rows make
    // program references ambiguous (the wrong row's video / metric config
    // can win). Case-insensitive on purpose - the resolver lowercases too.
    const newName = String(exerciseData.name || '').trim();
    const { data: dup, error: dupErr } = await supabase
      .from('exercises')
      .select('id')
      .ilike('exercise_name', newName)
      .limit(1);
    if (dupErr) return { status: 'Error', message: dupErr.message };
    if (dup && dup.length > 0) {
      return { status: 'Error', message: '"' + newName + '" already exists in the exercise library. Exercise names must be unique.' };
    }

    // isPublic: true -> shared public library row (no owner, visible to
    // everyone via ex_select). Only the admin can request this; the DB
    // policy ex_admin_public_insert rejects public inserts from anyone else.
    const isPublic = exerciseData.isPublic === true;
    const { error } = await supabase.from('exercises').insert({
      exercise_name: exerciseData.name, // CHANGED
      muscle_category: exerciseData.muscle || 'Other',
      video_url: exerciseData.video || '',
      metric_type: metricType,
      is_public: isPublic,
      owner_user_id: isPublic ? null : (user ? user.id : null)
    });
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const updateExerciseInLibrary = async (exerciseData) => {
  try {
    let metricType = null;
    if (exerciseData.formula === 'yes' || exerciseData.formula === 'weight') metricType = 'weight';
    else if (exerciseData.formula === 'time') metricType = 'time';
    else if (exerciseData.formula === 'distance') metricType = 'distance';
    else if (exerciseData.formula === 'reps_only') metricType = null; // no formula; the DB allows null|weight|time|distance only

    const targetName = exerciseData.originalName || exerciseData.name;
    // E1: renaming to a name that already exists would create the ambiguity
    // the add-path guards against - block it the same way.
    const newName = String(exerciseData.name || '').trim();
    const { data: dup, error: dupErr } = await supabase
      .from('exercises')
      .select('id')
      .ilike('exercise_name', newName)
      .neq('exercise_name', targetName)
      .limit(1);
    if (dupErr) return { status: 'Error', message: dupErr.message };
    if (dup && dup.length > 0) {
      return { status: 'Error', message: '"' + newName + '" already exists in the exercise library. Exercise names must be unique.' };
    }
    const { error } = await supabase.from('exercises')
      .update({
        exercise_name: exerciseData.name, // CHANGED
        muscle_category: exerciseData.muscle || 'Other',
        video_url: exerciseData.video || '',
        metric_type: metricType
      })
      .eq('exercise_name', targetName); // CHANGED
      
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// DELETE EXERCISE FUNCTION (missing from your api.js — add this now)
export const deleteExerciseFromLibrary = async (exerciseName) => {
  try {
    // E2: the database correctly refuses to delete an exercise that programs
    // or history still reference (FK restrict). Pre-check usage so the coach
    // gets a readable reason instead of a raw foreign-key error.
    const { data: exRows, error: exErr } = await supabase
      .from('exercises').select('id').eq('exercise_name', exerciseName);
    if (exErr) return { status: 'Error', message: exErr.message };
    const ids = (exRows || []).map(r => r.id);
    if (ids.length > 0) {
      const [peRes, lbRes] = await Promise.all([
        supabase.from('program_exercises').select('program_id').in('exercise_id', ids).limit(1),
        supabase.from('logbook_entries').select('id').in('exercise_id', ids).limit(1)
      ]);
      if (peRes.data && peRes.data.length > 0) {
        return { status: 'Error', message: 'This exercise is used by at least one program. Remove it from those programs first.' };
      }
      if (lbRes.data && lbRes.data.length > 0) {
        return { status: 'Error', message: 'This exercise has logged training history, so it cannot be deleted.' };
      }
    }
    const { error } = await supabase.from('exercises').delete().eq('exercise_name', exerciseName);
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const fetchHelpVideos = async () => {
  try {
    const { data, error } = await supabase
      .from('help_videos')
      .select('page_name, video_url');
    if (error) return [];
    return data || [];
  } catch { return []; }
};

export const updateProgram = async (oldName, programRows) => {
  try {
    // 1. Validate the new rows FIRST (all exercises resolve, nothing
    // missing) before touching the existing program — a failed save must
    // never leave the program damaged. The old order mutated first, so a
    // mid-save failure destroyed the program the user was editing.
    const { exMap, missing, error } = await resolveProgramExercises(programRows);
    if (error) return { status: 'Error', message: `Could not load exercise library: ${error}` };
    if (missing.length > 0) {
      return { status: 'Error', message: `Exercise not found in library: ${[...new Set(missing)].join(', ')}` };
    }

    // 2. Locate the existing program row(s) by name. Their id is the
    // anchor everything else references: assignments, logbook_entries
    // .program_id and shop product links all point at programs(id). The
    // old delete-then-reinsert approach swapped the id for a fresh one,
    // and the assignments FK's ON DELETE CASCADE silently wiped every
    // athlete's assignment — programs vanished from "My Programs" the
    // moment a coach re-saved them under the same name. So the id MUST
    // survive the edit.
    const { data: progs, error: selErr } = await supabase
      .from('programs')
      .select('id, owner_user_id')
      .eq('name', oldName);
    if (selErr) return { status: 'Error', message: selErr.message };
    if (!progs || progs.length === 0) return { status: 'Error', message: `Program not found: ${oldName}` };

    // RLS prg_write only lets a coach touch programs they own; editing
    // someone else's public program historically fell through to creating
    // the coach's own copy, so keep that behaviour instead of erroring.
    const { data: { user } } = await supabase.auth.getUser();
    const ownedIds = (progs || [])
      .filter(p => user && p.owner_user_id && p.owner_user_id === user.id)
      .map(p => p.id);
    if (ownedIds.length === 0) return await saveFullProgram(programRows);

    const firstRow = programRows[0];
    const { payload, warnings } = buildExercisePayload(programRows, exMap);

    // Atomic path (v1.14.1): metadata update + exercise replacement in ONE
    // transaction - the old delete-then-insert split could leave the program
    // with zero exercises if the insert failed. Only offered when exactly
    // one owned program matches the name; duplicate-name legacy rows keep
    // the legacy path (which updates all of them).
    if (ownedIds.length === 1) {
      try {
        const { error: rpcErr } = await supabase.rpc('update_program_atomic', {
          p_program_id: ownedIds[0], p_name: firstRow[0],
          p_category: firstRow[1] || 'Gym Workout',
          p_privacy: (firstRow[10] || 'PUBLIC').toLowerCase(),
          p_notes: firstRow[9] || '', p_media_url: firstRow[12] || '',
          p_exercises: payload
        });
        if (rpcErr) throw new Error(rpcErr.message);
        return { status: 'Success', warnings };
      } catch (rpcE) {
        if (!isMissingRpcError(rpcE.message)) {
          return { status: 'Error', message: rpcE.message };
        }
        // else: RPC not installed yet - fall through to the legacy path.
      }
    }

    // Legacy fallback path (pre-v1.14.1 database, or duplicate owned names).
    // 3. Update the metadata IN PLACE. The name column is included so a
    // rename edits the loaded program rather than leaving it stale.
    const { error: updErr } = await supabase.from('programs').update({
      name: firstRow[0],
      category: firstRow[1] || 'Gym Workout',
      privacy: (firstRow[10] || 'PUBLIC').toLowerCase(),
      notes: firstRow[9] || '',
      media_url: firstRow[12] || ''
    }).in('id', ownedIds);
    if (updErr) return { status: 'Error', message: updErr.message };

    // 4. Replace the exercise rows against the SAME program ids — only
    // program_exercises is rebuilt; assignments and history are untouched.
    const { error: delPeErr } = await supabase
      .from('program_exercises')
      .delete()
      .in('program_id', ownedIds);
    if (delPeErr) return { status: 'Error', message: delPeErr.message };

    await insertProgramExercises(ownedIds, programRows, exMap);

    return { status: 'Success', warnings };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// ==========================================
// LOGBOOK EDIT & AUDIT PIPES (Step B+C)
// ==========================================
export const updateLogbookEntry = async ({ athlete, sessionDate, exercise, setNumber, field, newValue }) => {
  try {
    const { data: ath } = await supabase.from('athletes').select('id').eq('name', athlete).single();
    if (!ath) return { status: 'Error', message: 'Athlete not found' };

    const { data: ex } = await supabase.from('exercises').select('id').eq('exercise_name', exercise).single(); // CHANGED
    if (!ex) return { status: 'Error', message: 'Exercise not found' };

    const { data: entries } = await supabase.from('logbook_entries')
      .select('id')
      .eq('athlete_id', ath.id)
      .eq('exercise_id', ex.id)
      .eq('date', sessionDate)
      .order('created_at', { ascending: true });

    if (!entries || entries.length < setNumber) return { status: 'Error', message: 'Entry not found' };

    const targetId = entries[setNumber - 1].id;
    const updateData = {};
    // Blank edits clear the value (null) instead of writing a fake 0 -
    // zeros must mean a genuine zero (same rule as the save path).
    if (field === 'weight') updateData.metric_value = newValue === '' ? null : (parseFloat(newValue) || 0);
    if (field === 'reps') updateData.reps = newValue === '' ? null : (parseInt(newValue) || 0);
    if (field === 'intensity') updateData.intensity_pct = newValue === '' ? null : (parseInt(newValue) || 0);

    const { error } = await supabase.from('logbook_entries').update(updateData).eq('id', targetId);
    if (error) return { status: 'Error', message: error.message };

    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// Audit rows are raw old/new JSON images written by the append-only
// write_audit_row() trigger (session_logs, schedule_sessions and — since
// v1.10.0 — medical_entries). The UUIDs they carry are resolved here,
// client-side: editor auth-uid -> athletes row (email/role), athlete_id
// -> athlete name, session_id -> schedule session (date + program).
export const fetchAuditLog = async (filters = {}) => {
  try {
    let query = supabase.from('audit_logs').select('*').order('created_at', { ascending: false });
    if (filters.dateStart) query = query.gte('created_at', filters.dateStart);
    if (filters.dateEnd) query = query.lte('created_at', filters.dateEnd + 'T23:59:59.999');
    const { data, error } = await query;
    if (error) return { status: 'Error', message: error.message };
    const rows = data || [];
    if (rows.length === 0) return { status: 'Success', data: [] };

    // One batched lookup maps every UUID the audit rows carry.
    const [athletesRes, sessionsRes] = await Promise.all([
      supabase.from('athletes').select('id, name, email, role, user_id'),
      supabase.from('schedule_sessions').select('id, date, session_type, attached_program_id, programs(name)')
    ]);
    const athById = {}, athByUser = {};
    (athletesRes.data || []).forEach(a => {
      athById[a.id] = a;
      if (a.user_id) athByUser[a.user_id] = a;
    });
    const sessById = {};
    if (sessionsRes.data) sessionsRes.data.forEach(ss => { sessById[ss.id] = ss; });

    // Humanise one audit field value ('' / null / booleans -> display text)
    const fmt = (v) => {
      if (v === null || v === undefined || v === '') return null;
      if (typeof v === 'boolean') return v ? 'Yes' : 'No';
      return String(v);
    };

    // The client-meaningful columns write_audit_row() captures, in display order
    const AUDIT_FIELDS = [
      ['date', 'Date'], ['session_type', 'Session Type'], ['actual_mins', 'Actual Minutes'],
      ['actual_rpe', 'RPE'], ['notes', 'Notes'], ['audit_mode', 'Audit Mode'], ['audit_notes', 'Audit Notes'],
      ['body_part', 'Body Part'], ['pain_level', 'Pain Level'], ['mechanism', 'Mechanism'],
      ['training_status', 'Training Status'], ['is_resolved', 'Resolved'],
      ['date_resolved', 'Date Resolved'], ['injury_grade', 'Injury Grade']
    ];

    const entries = rows.map(r => {
      const oldD = r.old_data || {}, newD = r.new_data || {};
      // First human-readable field that actually changed
      let fieldChanged = 'row updated', oldValue = null, newValue = null;
      for (const [key, label] of AUDIT_FIELDS) {
        if (key in newD && newD[key] !== oldD[key]) {
          fieldChanged = label;
          oldValue = fmt(oldD[key]);
          newValue = fmt(newD[key]);
          break;
        }
      }
      const athleteRow = athById[newD.athlete_id || oldD.athlete_id] || null;
      const editor = athByUser[r.changed_by] || null;
      // session_logs audit rows: record_id IS the log id; the proposal it
      // completed (if any) is new_data.session_id. schedule_sessions rows:
      // record_id IS the proposal.
      const sessRef = r.table_name === 'schedule_sessions'
        ? sessById[r.record_id]
        : sessById[newD.session_id || oldD.session_id] || null;
      return {
        id: r.id,
        table: r.table_name,
        date: r.created_at,
        athlete: athleteRow ? athleteRow.name : 'Unknown athlete',
        // AuditView headline renders "{athlete} — {exercise}"
        exercise: r.table_name === 'medical_entries'
          ? (fmt(newD.body_part || oldD.body_part) || 'Medical entry')
          : r.table_name === 'schedule_sessions' ? 'Proposed session' : 'Training session',
        sessionDate: r.table_name === 'medical_entries'
          ? fmt(newD.date_logged || oldD.date_logged)
          : fmt(newD.date || (sessRef && sessRef.date)),
        program: sessRef && sessRef.programs ? sessRef.programs.name : '',
        setNumber: null,
        fieldChanged, oldValue, newValue,
        whoEmail: editor && editor.email ? editor.email : '',
        whoName: editor ? editor.name : '',
        whoRole: editor && editor.role ? editor.role : 'unknown'
      };
    });

    let out = entries;
    if (filters.athlete) {
      const f = filters.athlete.toLowerCase();
      out = out.filter(e => String(e.athlete || '').toLowerCase().includes(f));
    }
    if (filters.program) {
      const f = filters.program.toLowerCase();
      out = out.filter(e => String(e.program || '').toLowerCase().includes(f));
    }
    return { status: out.length === 0 ? 'Empty' : 'Success', data: out };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export function getMediaType(url) {
  if (!url) return null;
  try {
    const ext = url.split('.').pop().split('?')[0].toLowerCase();
    const videoExts = ['mp4', 'webm', 'mov', 'avi', 'mkv', 'm4v'];
    const audioExts = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'];
    if (videoExts.includes(ext)) return 'video';
    if (audioExts.includes(ext)) return 'audio';
    return 'video';
  } catch { return 'video'; }
}

export function parseProgramsFromRaw(rawPrograms, coachEmail) {
  const programs = [];
  if (!rawPrograms || rawPrograms.length <= 1) return programs;
  for (let i = 1; i < rawPrograms.length; i++) {
    const row = rawPrograms[i];
    const name = String(row[0] || '').trim();
    const privacyLevel = (row.length > 10 && String(row[10]).trim()) ? String(row[10]).trim() : 'PRIVATE';
    const ownerEmail = (row.length > 11 && String(row[11]).trim()) ? String(row[11]).trim() : '';
    const mediaUrl = (row.length > 12 && String(row[12]).trim()) ? String(row[12]).trim() : '';
    if (!name) continue;
    programs.push({
      name, privacyLevel, ownerEmail, mediaUrl,
      mediaType: mediaUrl ? getMediaType(mediaUrl) : null,
      isOwnedByCoach: ownerEmail.toLowerCase() === (coachEmail || '').toLowerCase(),
      rawData: row
    });
  }
  return programs;
}

// ==========================================
// SHOP PIPES (v1.5.0) — Paddle catalog + entitlements
// ==========================================
export const fetchShopProducts = async (includeInactive = false) => {
  try {
    let q = supabase
      .from('shop_products')
      .select('id, slug, name, blurb, product_type, fulfilment, paddle_price_id, linked_program_id, price_display, price_usd, grants_pods, grants_coach_role, is_active, sort_order, athlete_guidance, archived_at')
      .order('sort_order', { ascending: true });
    // v1.13.0: archived products drop off the shop front entirely
    if (!includeInactive) q = q.eq('is_active', true).is('archived_at', null);
    const { data, error } = await q;
    if (error) return { products: [], error: error.message };
    return { products: data || [], error: null };
  } catch (err) { return { products: [], error: err.message }; }
};

// The signed-in athlete's entitlement rows (RLS: own rows only).
export const fetchMyEntitlements = async () => {
  try {
    const { data, error } = await supabase
      .from('user_entitlements')
      .select('id, product_id, status, purchased_at, canceled_at, shop_products(name, slug, product_type, grants_pods, grants_coach_role)')
      .in('status', ['active', 'lifetime', 'past_due']);
    if (error) return { entitlements: [], error: error.message };
    return { entitlements: data || [], error: null };
  } catch (err) { return { entitlements: [], error: err.message }; }
};

// Pod names unlocked purely by purchase (RPC, see functions.sql v1.5.0).
export const fetchEntitledPods = async () => {
  try {
    const { data, error } = await supabase.rpc('viewer_entitled_pods');
    if (error) return { pods: [], error: error.message };
    return { pods: (data || []).map(p => String(p).toLowerCase().trim()).filter(Boolean), error: null };
  } catch (err) { return { pods: [], error: err.message }; }
};

// FINAL pods for the signed-in athlete:
//   granted   (admin-set athlete_team_memberships.active_pods)
//   ∪ purchased (user_entitlements via viewer_entitled_pods)
// No defaults anywhere — no access means no pod cards in the whole app.
export const fetchMyPods = async () => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { pods: [], error: 'Not signed in' };

    const [athRes, entRes] = await Promise.all([
      supabase.from('athletes')
        .select('id, athlete_team_memberships(active_pods)')
        .eq('user_id', user.id)
        .limit(1),
      fetchEntitledPods()
    ]);

    if (athRes.error) return { pods: [], error: athRes.error.message };

    const granted = ((athRes.data?.[0]?.athlete_team_memberships) || [])
      .flatMap(m => m.active_pods || []);
    const purchased = entRes.pods || [];

    const pods = Array.from(new Set(
      [...granted, ...purchased].map(p => String(p).toLowerCase().trim()).filter(Boolean)
    ));
    return { pods, error: null };
  } catch (err) { return { pods: [], error: err.message }; }
};

// ---------- ADMIN PIPES (/manage-shop) — RLS: single shop admin ----------
// Shop governance is locked to ONE account via the
// is_shop_admin() DB function — see shop_admin_v1.5.1.sql. Club admins
// (coach promotions) no longer imply shop powers.
export const isShopAdmin = async () => {
  try {
    const { data, error } = await supabase.rpc('is_shop_admin');
    if (error) return { isAdmin: false, error: error.message };
    return { isAdmin: data === true, error: null };
  } catch (err) { return { isAdmin: false, error: err.message }; }
};

export const adminListShopProducts = async () => fetchShopProducts(true);

export const adminUpsertShopProduct = async (product) => {
  try {
    const { data, error } = await supabase
      .from('shop_products')
      .upsert(product, { onConflict: 'slug' })
      .select()
      .single();
    if (error) return { product: null, error: error.message };
    return { product: data, error: null };
  } catch (err) { return { product: null, error: err.message }; }
};

export const adminDeleteShopProduct = async (productId) => {
  try {
    const { error } = await supabase.from('shop_products').delete().eq('id', productId);
    return { error: error ? error.message : null };
  } catch (err) { return { error: err.message }; }
};

// ==========================================
// PROGRAM BUNDLES + GUIDANCE CARDS (v1.13.0)
// One shop product bundles many ordered programs; ONE guidance sheet
// (dos/donts/red_flags/note) lives on the product — never per program,
// never inherited. Shared programs resolve deterministically in the RPC.
// ==========================================

// v1.13.0: archive / restore instead of hard delete — products with
// entitlements must never be deleted (Manage Shop blocks it). Archived
// products drop off the shop front and out of bundle building while
// existing entitlements and their access keep working.
export const adminArchiveShopProduct = async (productId, archived) => {
  try {
    const { error } = await supabase.from('shop_products')
      .update({ archived_at: archived ? new Date().toISOString() : null })
      .eq('id', productId);
    return { error: error ? error.message : null };
  } catch (err) { return { error: err.message }; }
};

// v1.13.0: the bundle of one product, ordered (admin editor source).
export const adminFetchProgramBundle = async (productId) => {
  try {
    const { data, error } = await supabase
      .from('shop_product_programs')
      .select('id, product_id, program_id, programs(name), sort_order, stage_label, advance_criteria')
      .eq('product_id', productId)
      .order('sort_order', { ascending: true });
    if (error) return { bundle: [], error: error.message };
    return {
      bundle: (data || []).map(r => ({
        id: r.id,
        program_id: r.program_id,
        program_name: r.programs ? r.programs.name : '',
        sort_order: r.sort_order,
        stage_label: r.stage_label || '',
        advance_criteria: r.advance_criteria || ''
      })),
      error: null
    };
  } catch (err) { return { bundle: [], error: err.message }; }
};

// v1.13.0: replace a product's whole bundle. sort_order is the array index,
// so the editor list is the single source of truth for ordering.
export const adminSetProgramBundle = async (productId, entries) => {
  try {
    const del = await supabase.from('shop_product_programs').delete().eq('product_id', productId);
    if (del.error) return { error: del.error.message };
    const rows = (entries || []).map((e, i) => ({
      product_id: productId,
      program_id: e.program_id,
      sort_order: i,
      stage_label: e.stage_label || null,
      advance_criteria: e.advance_criteria || null
    }));
    if (rows.length) {
      const ins = await supabase.from('shop_product_programs').insert(rows);
      if (ins.error) return { error: ins.error.message };
    }
    return { error: null };
  } catch (err) { return { error: err.message }; }
};

// v1.13.0: guidance sheets for one program (athlete-facing). The program is
// resolved by NAME — the viewer's currency — and every sheet is gated on an
// active entitlement inside the RPC. The client sorts by purchased_at desc:
// the first row is the resolved sheet, the rest render collapsed under
// "Also applies to you".
export const fetchProgramGuidance = async (programName) => {
  try {
    const { data, error } = await supabase.rpc('program_guidance_sheets', { p_program_name: programName });
    if (error) return { sheets: [], error: error.message };
    return { sheets: data || [], error: null };
  } catch (err) { return { sheets: [], error: err.message }; }
};

// v1.13.0: how many products with active entitlements reference a program —
// powers the Program Builder edit warning ("changes will affect existing
// athletes"). Resolves by name, same as the viewer.
export const programLiveProductCount = async (programName) => {
  try {
    const { data, error } = await supabase.rpc('program_live_product_count', { p_program_name: programName });
    if (error) return { count: 0, error: error.message };
    return { count: data || 0, error: null };
  } catch (err) { return { count: 0, error: err.message }; }
};

// v1.10.1: pending club signups — signups with no club yet (and any
// legacy stray), surfaced to the shop admin for one-click approval.
export const adminListPendingSignups = async () => {
  try {
    const { data, error } = await supabase
      .from('athletes')
      .select('id, name, email, role, requested_club_id, created_at, clubs!athletes_requested_club_id_fkey(name)')
      .is('primary_club_id', null)
      .order('created_at', { ascending: true });
    if (error) return { pending: [], error: error.message };
    return { pending: (data || []).map(p => ({ ...p, requested_club_name: p.clubs ? p.clubs.name : null })), error: null };
  } catch (err) { return { pending: [], error: err.message }; }
};

// One-click approve: anchors the signup into their requested club (or an
// explicit club — the RPC validates admin-of-target-club or shop admin).
export const adminApproveClubRequest = async (athleteId, clubId = null) => {
  try {
    const { data, error } = await supabase.rpc('approve_club_request', { p_athlete_id: athleteId, p_club_id: clubId });
    return { result: data, error: error ? error.message : null };
  } catch (err) { return { error: err.message }; }
};

// =====================================================================
// v1.15.0 — COACH TEAMS: self-serve team signup pathway
// =====================================================================

// The signup picker lists every team (teams_signup_select = read-all, same
// as clubs_signup_select). Coach teams created from the Coach Hub land in
// the system 'FactorPrep Coach Teams' club; POA clubs' teams appear here
// automatically too.
export const listSignupTeams = async () => {
  try {
    const { data, error } = await supabase
      .from('teams')
      .select('id, name, club_id, clubs(name)')
      .order('name', { ascending: true });
    if (error) return { teams: [], error: error.message };
    return { teams: (data || []).map(t => ({ ...t, club_name: t.clubs ? t.clubs.name : null })), error: null };
  } catch (err) { return { teams: [], error: err.message }; }
};

// The signed-in coach's own teams (tm_select admits user_id = auth.uid();
// left_at null filters out any historic departures).
export const listMyCoachTeams = async () => {
  try {
    const { data, error } = await supabase
      .from('team_memberships')
      .select('team_id, teams(id, name, club_id, clubs(name))')
      .is('left_at', null);
    if (error) return { teams: [], error: error.message };
    return { teams: (data || []).map(m => ({
      ...m.teams,
      club_name: m.teams && m.teams.clubs ? m.teams.clubs.name : null
    })), error: null };
  } catch (err) { return { teams: [], error: err.message }; }
};

// Create (idempotently) the coach's auto team. SECURITY DEFINER RPC
// validates the coaching role and inserts the team_memberships row — the
// coach has no direct teams_insert rights.
export const createCoachTeam = async (name) => {
  try {
    const { data, error } = await supabase.rpc('create_coach_team', { p_name: name });
    if (error) return { teamId: null, error: error.message };
    return { teamId: data, error: null };
  } catch (err) { return { teamId: null, error: err.message }; }
};

// Rename my team (teams_update admits the team coach since v1.15.0).
// Requests are stored by team id, so renaming never orphans a pending
// signup.
export const renameCoachTeam = async (teamId, name) => {
  try {
    const { error } = await supabase
      .from('teams')
      .update({ name: String(name || '').trim() })
      .eq('id', teamId);
    return { error: error ? error.message : null };
  } catch (err) { return { error: err.message }; }
};

// Pending signups that requested a team. RLS shows me only requests aimed
// at teams I coach (plus whatever club-admin/shop-admin visibility I have —
// the caller filters to my own teams anyway).
export const listTeamPendingSignups = async () => {
  try {
    const { data, error } = await supabase
      .from('athletes')
      .select('id, name, email, role, requested_team_id, created_at, teams!athletes_requested_team_id_fkey(name)')
      .is('primary_club_id', null)
      .not('requested_team_id', 'is', null)
      .order('created_at', { ascending: true });
    if (error) return { pending: [], error: error.message };
    return { pending: (data || []).map(p => ({
      ...p,
      requested_team_name: p.teams ? p.teams.name : null
    })), error: null };
  } catch (err) { return { pending: [], error: err.message }; }
};

// One-click approve on the Coach Hub: anchors the signup into their
// requested team's club + adds the team membership (the RPC validates
// team coach / club admin / shop admin).
export const approveTeamRequest = async (athleteId) => {
  try {
    const { data, error } = await supabase.rpc('approve_team_request', { p_athlete_id: athleteId });
    return { result: data, error: error ? error.message : null };
  } catch (err) { return { error: err.message }; }
};

export const adminListAthletes = async () => {
  try {
    const { data, error } = await supabase
      .from('athletes')
      .select('id, name, email, role, primary_club_id')
      .order('name', { ascending: true });
    if (error) return { athletes: [], error: error.message };
    return { athletes: data || [], error: null };
  } catch (err) { return { athletes: [], error: err.message }; }
};

export const adminListEntitlements = async () => {
  try {
    const { data, error } = await supabase
      .from('user_entitlements')
      .select('id, athlete_id, product_id, status, purchased_at, canceled_at, athletes(name, email), shop_products(name, slug, product_type, grants_pods)')
      .order('purchased_at', { ascending: false });
    if (error) return { entitlements: [], error: error.message };
    return { entitlements: data || [], error: null };
  } catch (err) { return { entitlements: [], error: err.message }; }
};

// Admin-granted entitlement (comp pods, manual Team/Club fulfilment).
// Always 'lifetime' — admin grants are permanent until revoked.
// MIRRORS the Paddle webhook purchase path (supabase/functions/
// paddle-webhook/index.ts): a product with grants_coach_role elevates the
// athlete's role to 'coach', so a manual Coaching Kit grant behaves
// identically to buying the Coaching Kit in the shop — all pods AND the
// Coach Hub.
export const adminGrantEntitlement = async (athleteId, productId) => {
  try {
    const { data: product, error: prodErr } = await supabase
      .from('shop_products')
      .select('id, name, grants_coach_role')
      .eq('id', productId)
      .single();
    if (prodErr) return { entitlement: null, error: prodErr.message };

    const { data, error } = await supabase
      .from('user_entitlements')
      .upsert(
        { athlete_id: athleteId, product_id: productId, status: 'lifetime' },
        { onConflict: 'athlete_id,product_id' }
      )
      .select()
      .single();
    if (error) return { entitlement: null, error: error.message };

    let roleChanged = false;
    if (product?.grants_coach_role) {
      const { error: roleErr } = await supabase
        .from('athletes')
        .update({ role: 'coach' })
        .eq('id', athleteId);
      if (roleErr) {
        return { entitlement: data, error: `Entitlement granted but coach role update failed: ${roleErr.message}` };
      }
      roleChanged = true;
    }
    return { entitlement: data, error: null, roleChanged };
  } catch (err) { return { entitlement: null, error: err.message }; }
};

// MIRRORS the Paddle webhook cancel path: revoking a coach-role product
// downgrades the athlete back to 'athlete' UNLESS they still hold another
// coach-role entitlement (active/lifetime) — identical to buying and
// cancelling a Coaching Kit.
export const adminRevokeEntitlement = async (entitlementId) => {
  try {
    // Fetch the entitlement + its product's coach flag BEFORE deleting,
    // so we know whether the role needs handling after the delete.
    const { data: ent, error: fetchErr } = await supabase
      .from('user_entitlements')
      .select('id, athlete_id, shop_products(grants_coach_role)')
      .eq('id', entitlementId)
      .single();
    if (fetchErr) return { error: fetchErr.message };

    const { error } = await supabase.from('user_entitlements').delete().eq('id', entitlementId);
    if (error) return { error: error.message };

    let roleChanged = false;
    if (ent?.shop_products?.grants_coach_role) {
      const { data: others } = await supabase
        .from('user_entitlements')
        .select('id, shop_products(grants_coach_role)')
        .eq('athlete_id', ent.athlete_id)
        .in('status', ['active', 'lifetime']);
      const stillCoach = (others || []).some(o => o.shop_products?.grants_coach_role);
      if (!stillCoach) {
        const { error: roleErr } = await supabase
          .from('athletes')
          .update({ role: 'athlete' })
          .eq('id', ent.athlete_id);
        if (roleErr) {
          return { error: `Entitlement revoked but coach role update failed: ${roleErr.message}` };
        }
        roleChanged = true;
      }
    }
    return { error: null, roleChanged };
  } catch (err) { return { error: err.message }; }
};

// ---------- ADMIN: TEAMS (v1.9.18) — Manage Shop → Teams tab ----------
// RLS: atm_write / teams_update already allow club admins to manage teams
// and athlete_team_memberships (see policies.sql) — no policy changes
// needed for these. Team creation needed a new teams_insert policy
// (teams_insert_policy_v1.9.18.sql) since clubs admin'd by the caller.

// Teams in the caller's admin club(s).
export const adminListTeams = async () => {
  try {
    const { data, error } = await supabase
      .from('teams')
      .select('id, name, club_id, clubs(name)')
      .order('name', { ascending: true });
    if (error) return { teams: [], error: error.message };
    return { teams: data || [], error: null };
  } catch (err) { return { teams: [], error: err.message }; }
};

// Create a team under the caller's admin club. Anchored on the caller's
// athlete row primary_club_id (same pattern as the treatment pod code).
export const adminCreateTeam = async (name) => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { team: null, error: 'Not signed in' };
    const { data: mine, error: mineErr } = await supabase
      .from('athletes').select('primary_club_id').eq('user_id', user.id).maybeSingle();
    if (mineErr) return { team: null, error: mineErr.message };
    if (!mine?.primary_club_id) return { team: null, error: 'No club found for your account — create the team via SQL instead.' };
    const { data, error } = await supabase
      .from('teams')
      .insert({ name: name.trim(), club_id: mine.primary_club_id })
      .select('id, name, club_id')
      .single();
    if (error) return { team: null, error: error.message };
    return { team: data, error: null };
  } catch (err) { return { team: null, error: err.message }; }
};

// All athlete_team_memberships with athlete + team names (roster table).
export const adminListTeamMemberships = async () => {
  try {
    const { data, error } = await supabase
      .from('athlete_team_memberships')
      .select('id, athlete_id, team_id, active_pods, is_active, joined_at, athletes(name, email), teams(name, club_id)')
      .order('joined_at', { ascending: true });
    if (error) return { memberships: [], error: error.message };
    return { memberships: data || [], error: null };
  } catch (err) { return { memberships: [], error: err.message }; }
};

// Add an athlete to a team. active_pods starts EMPTY on purpose: pods are
// shop-managed now (grants_pods + user_entitlements) — granting pods via
// membership is the legacy path and only leads to two sources of truth.
export const adminAddTeamMembership = async (athleteId, teamId) => {
  try {
    const { data, error } = await supabase
      .from('athlete_team_memberships')
      .insert({ athlete_id: athleteId, team_id: teamId, active_pods: [], is_active: true })
      .select('id, athlete_id, team_id')
      .single();
    if (error) return { membership: null, error: error.message };
    return { membership: data, error: null };
  } catch (err) { return { membership: null, error: err.message }; }
};

export const adminRemoveTeamMembership = async (membershipId) => {
  try {
    const { error } = await supabase
      .from('athlete_team_memberships')
      .delete().eq('id', membershipId);
    return { error: error ? error.message : null };
  } catch (err) { return { error: err.message }; }
};

export const adminSetMembershipActive = async (membershipId, isActive) => {
  try {
    const { error } = await supabase
      .from('athlete_team_memberships')
      .update({ is_active: isActive }).eq('id', membershipId);
    return { error: error ? error.message : null };
  } catch (err) { return { error: err.message }; }
};

// ==========================================
// TREATMENT POD (v1.7.0) — club therapists,
// availability slots and bookings.
// Therapists = athletes with role 'therapist' + a club_therapists
// profile row. Bookings link to injuries via medical_entries.injury_id.
// ==========================================

// Signed-in user's athletes row (id / role / primary club anchor).
export const fetchCurrentAthlete = async () => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { athlete: null, error: 'Not signed in' };
    const { data, error } = await supabase
      .from('athletes')
      .select('id, name, role, primary_club_id')
      .eq('user_id', user.id)
      .maybeSingle();
    if (error) return { athlete: null, error: error.message };
    return { athlete: data || null, error: null };
  } catch (err) { return { athlete: null, error: err.message }; }
};

// My therapist profile (club_therapists row), if any.
export const fetchMyTherapistProfile = async () => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { profile: null, error: 'Not signed in' };
    const { data: mine } = await supabase.from('athletes').select('id').eq('user_id', user.id).maybeSingle();
    if (!mine) return { profile: null, error: null };
    const { data, error } = await supabase
      .from('club_therapists')
      .select('id, specialty, default_duration_mins, bio, is_active')
      .eq('athlete_id', mine.id)
      .maybeSingle();
    if (error) return { profile: null, error: error.message };
    return { profile: data || null, error: null };
  } catch (err) { return { profile: null, error: err.message }; }
};

// Create/update my own therapist profile (self-setup after role promotion).
export const upsertMyTherapistProfile = async ({ specialty, defaultDurationMins, bio }) => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { status: 'Error', message: 'Not signed in' };
    const { data: mine } = await supabase.from('athletes').select('id').eq('user_id', user.id).maybeSingle();
    if (!mine) return { status: 'Error', message: 'Athlete record not found — ask your club admin.' };
    const payload = {
      athlete_id: mine.id,
      specialty: specialty || 'Physiotherapist',
      default_duration_mins: parseInt(defaultDurationMins) || 45,
      bio: bio || '',
      is_active: true
    };
    const { error } = await supabase.from('club_therapists').upsert(payload, { onConflict: 'athlete_id' });
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// Active therapists at a club (for the booking picker + staff lists).
export const fetchClubTherapists = async (clubId, includeInactive = false) => {
  try {
    if (!clubId) return { data: [], error: 'No club selected.' };
    let q = supabase
      .from('club_therapists')
      .select('id, specialty, default_duration_mins, bio, is_active, athletes(id, name, email, primary_club_id)')
      .eq('athletes.primary_club_id', clubId);
    if (!includeInactive) q = q.eq('is_active', true);
    const { data, error } = await q;
    if (error) return { data: [], error: error.message };
    const rows = (data || []).sort((a, b) => String(a.athletes?.name || '').localeCompare(String(b.athletes?.name || '')));
    return { data: rows, error: null };
  } catch (err) { return { data: [], error: err.message }; }
};

// CLUB ADMIN: add a therapist by email (they must have signed up first).
// Also promotes their role to 'therapist' when the caller has the rights;
// role promotion failure is non-fatal (the profile is what unlocks
// availability management — see treatment_pod_v1.7.0.sql).
export const adminAddTherapist = async ({ email, specialty, defaultDurationMins }) => {
  try {
    if (!email) return { status: 'Error', message: 'Email is required.' };
    const { data: ath, error: athErr } = await supabase
      .from('athletes')
      .select('id, name, primary_club_id, role')
      .ilike('email', String(email).toLowerCase().trim())
      .maybeSingle();
    if (athErr) return { status: 'Error', message: athErr.message };
    if (!ath) return { status: 'Error', message: 'No signed-up member with that email. Ask them to sign up first.' };
    if (!ath.primary_club_id) return { status: 'Error', message: 'That member has no primary club set — set it in the admin panel first.' };

    const { error: insErr } = await supabase.from('club_therapists').upsert({
      athlete_id: ath.id,
      specialty: specialty || 'Physiotherapist',
      default_duration_mins: parseInt(defaultDurationMins) || 45,
      is_active: true
    }, { onConflict: 'athlete_id' });
    if (insErr) return { status: 'Error', message: insErr.message };

    if (ath.role !== 'therapist') {
      const { error: roleErr } = await supabase.from('athletes').update({ role: 'therapist' }).eq('id', ath.id);
      if (roleErr) console.warn('Role promotion skipped:', roleErr.message);
    }
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// CLUB ADMIN: deactivate/reactivate a therapist (keeps history).
export const adminSetTherapistActive = async (therapistId, isActive) => {
  try {
    const { error } = await supabase.from('club_therapists').update({ is_active: !!isActive }).eq('id', therapistId);
    return { error: error ? error.message : null };
  } catch (err) { return { error: err.message }; }
};

// Availability slots. therapistId filters to one therapist; clubId shows
// the whole club (staff view). fromDate defaults to today.
export const fetchTherapistSlots = async ({ therapistId, clubId, fromDate, toDate } = {}) => {
  try {
    const from = fromDate || new Date().toISOString().split('T')[0];
    let q = supabase
      .from('therapist_slots')
      .select('id, date, start_time, duration_mins, status, club_id, club_therapists(specialty, athletes(name))')
      .gte('date', from)
      .order('date', { ascending: true })
      .order('start_time', { ascending: true });
    if (therapistId) q = q.eq('therapist_id', therapistId);
    if (clubId) q = q.eq('club_id', clubId);
    if (toDate) q = q.lte('date', toDate);
    const { data, error } = await q;
    if (error) return { data: [], error: error.message };
    return { data: data || [], error: null };
  } catch (err) { return { data: [], error: err.message }; }
};

// Therapist (or club admin) publishes/updates an availability slot.
// The DURATION is set here — this is the "treatment session length".
export const saveTherapistSlot = async ({ id, therapistId, clubId, date, startTime, durationMins }) => {
  try {
    if (!date || !startTime) return { status: 'Error', message: 'Date and start time are required.' };
    const dur = parseInt(durationMins);
    if (!dur || dur <= 0) return { status: 'Error', message: 'Duration must be greater than zero minutes.' };
    const payload = {
      therapist_id: therapistId,
      club_id: clubId,
      date,
      start_time: startTime,
      duration_mins: dur
    };
    const q = id
      ? supabase.from('therapist_slots').update(payload).eq('id', id)
      : supabase.from('therapist_slots').insert(payload);
    const { error } = await q;
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const deleteTherapistSlot = async (slotId) => {
  try {
    const { error } = await supabase.from('therapist_slots').delete().eq('id', slotId);
    return { error: error ? error.message : null };
  } catch (err) { return { error: err.message }; }
};

// Athlete books an open slot (atomic RPC — see treatment_pod_v1.7.0.sql).
export const bookTreatmentSlot = async ({ slotId, treatmentType, injuryId, notes }) => {
  try {
    const { data, error } = await supabase.rpc('book_treatment_slot', {
      p_slot_id: slotId,
      p_treatment_type: treatmentType || 'Physiotherapy',
      p_injury_id: injuryId || null,
      p_notes: notes || null
    });
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success', bookingId: data };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const cancelTreatmentBooking = async (bookingId) => {
  try {
    const { error } = await supabase.rpc('cancel_treatment_booking', { p_booking_id: bookingId });
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

export const completeTreatmentBooking = async (bookingId) => {
  try {
    const { error } = await supabase.rpc('complete_treatment_booking', { p_booking_id: bookingId });
    if (error) return { status: 'Error', message: error.message };
    return { status: 'Success' };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

// Booking read shape — slot (date/time/duration/therapist) + injury link.
const TREATMENT_BOOKING_SELECT = 'id, treatment_type, notes, status, created_at, injury_id, medical_entries(body_part), therapist_slots(date, start_time, duration_mins, status, club_therapists(specialty, athletes(name)))';

const shapeBooking = (b) => ({
  id: b.id,
  treatmentType: b.treatment_type,
  notes: b.notes || '',
  status: b.status,
  injuryBodyPart: b.medical_entries ? (b.medical_entries.body_part || null) : null,
  date: b.therapist_slots ? b.therapist_slots.date : null,
  startTime: b.therapist_slots ? String(b.therapist_slots.start_time).slice(0, 5) : null,
  durationMins: b.therapist_slots ? b.therapist_slots.duration_mins : null,
  therapistName: (b.therapist_slots && b.therapist_slots.club_therapists && b.therapist_slots.club_therapists.athletes)
    ? b.therapist_slots.club_therapists.athletes.name : '',
  therapistSpecialty: (b.therapist_slots && b.therapist_slots.club_therapists)
    ? b.therapist_slots.club_therapists.specialty : ''
});

const sortBookingsByDateTime = (rows) => rows.sort((a, b) =>
  String(a.date || '').localeCompare(String(b.date || '')) ||
  String(a.startTime || '').localeCompare(String(b.startTime || '')));

// Athlete: my bookings.
export const fetchMyTreatmentBookings = async () => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { data: [], error: 'Not signed in' };
    const { data: mine } = await supabase.from('athletes').select('id').eq('user_id', user.id).maybeSingle();
    if (!mine) return { data: [], error: null };
    const { data, error } = await supabase
      .from('treatment_bookings')
      .select(TREATMENT_BOOKING_SELECT)
      .eq('athlete_id', mine.id)
      .order('created_at', { ascending: false });
    if (error) return { data: [], error: error.message };
    return { data: sortBookingsByDateTime((data || []).map(shapeBooking)), error: null };
  } catch (err) { return { data: [], error: err.message }; }
};

// Therapist: bookings for my slots.
export const fetchTherapistBookings = async () => {
  try {
    const profRes = await fetchMyTherapistProfile();
    if (!profRes.profile) return { data: [], error: null };
    const { data, error } = await supabase
      .from('treatment_bookings')
      .select(TREATMENT_BOOKING_SELECT + ', athletes(name)')
      .eq('therapist_slots.therapist_id', profRes.profile.id)
      .order('created_at', { ascending: false });
    if (error) return { data: [], error: error.message };
    const rows = (data || []).map(b => ({ ...shapeBooking(b), athleteName: b.athletes ? b.athletes.name : '' }));
    return { data: sortBookingsByDateTime(rows), error: null };
  } catch (err) { return { data: [], error: err.message }; }
};

// Coach / club admin: every booking in the club.
export const fetchClubTreatmentBookings = async (clubId) => {
  try {
    if (!clubId) return { data: [], error: 'No club selected.' };
    const { data, error } = await supabase
      .from('treatment_bookings')
      .select(TREATMENT_BOOKING_SELECT + ', athletes(name)')
      .eq('club_id', clubId)
      .order('created_at', { ascending: false });
    if (error) return { data: [], error: error.message };
    const rows = (data || []).map(b => ({ ...shapeBooking(b), athleteName: b.athletes ? b.athletes.name : '' }));
    return { data: sortBookingsByDateTime(rows), error: null };
  } catch (err) { return { data: [], error: err.message }; }
};

// Open (unresolved) injuries for the booking → injury link.
export const fetchMyOpenInjuries = async () => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { data: [], error: 'Not signed in' };
    const { data: mine } = await supabase.from('athletes').select('id').eq('user_id', user.id).maybeSingle();
    if (!mine) return { data: [], error: null };
    const { data, error } = await supabase
      .from('medical_entries')
      .select('id, date_logged, body_part, pain_level, injury_grade, training_status')
      .eq('athlete_id', mine.id)
      .eq('is_resolved', false)
      .is('deleted_at', null)
      .order('date_logged', { ascending: false });
    if (error) return { data: [], error: error.message };
    return { data: data || [], error: null };
  } catch (err) { return { data: [], error: err.message }; }
};

// ==========================================
// MESSAGING (v1.11.0) — see messaging_v1.11.0.sql
// Threads are strictly 1 athlete ↔ 1 staff member. Staff = the athlete's
// coach_user_id OR an active team coach of one of their active teams.
// All writes go through the security-definer RPCs; RLS gates reads.
// ==========================================

// Threads for the signed-in user (staff OR athlete view — RLS scopes it).
// Reads own receipts so the caller can compute unread badges client-side.
export const fetchMessagingThreads = async () => {
  try {
    const { data, error } = await supabase
      .from('message_threads')
      .select(`
        id, staff_id, athlete_id, broadcast_group, staff_name, athlete_name,
        message_count, last_message_at, last_message_sender_id, created_at,
        message_reads(last_read_at)
      `)
      .order('last_message_at', { ascending: false });
    if (error) return { threads: [], error: error.message };
    const threads = (data || []).map(t => ({
      id: t.id,
      staffId: t.staff_id,
      athleteId: t.athlete_id,
      broadcastGroup: t.broadcast_group,
      staffName: t.staff_name,
      athleteName: t.athlete_name,
      messageCount: t.message_count,
      lastMessageAt: t.last_message_at,
      lastMessageSenderId: t.last_message_sender_id,
      createdAt: t.created_at,
      // RLS restricts message_reads to the signed-in user's own row.
      myLastReadAt: (t.message_reads && t.message_reads[0] && t.message_reads[0].last_read_at) || null
    }));
    return { threads, error: null };
  } catch (err) { return { threads: [], error: err.message }; }
};

// All messages in one thread (RLS: participant only).
export const fetchThreadMessages = async (threadId) => {
  try {
    const { data, error } = await supabase
      .from('thread_messages')
      .select('id, thread_id, sender_id, body, created_at')
      .eq('thread_id', threadId)
      .order('created_at', { ascending: true });
    if (error) return { messages: [], error: error.message };
    return { messages: data || [], error: null };
  } catch (err) { return { messages: [], error: err.message }; }
};

// Reply to an existing thread (RLS: participant insert). Returns error msg.
export const replyToThread = async (threadId, body) => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { error: 'Not signed in.' };
    const trimmed = (body || '').trim();
    if (!trimmed) return { error: 'Message cannot be empty.' };
    if (trimmed.length > 4000) return { error: 'Message must be under 4000 characters.' };
    const { error } = await supabase.from('thread_messages').insert({
      thread_id: threadId,
      sender_id: user.id,
      body: trimmed
    });
    return error ? { error: error.message } : { error: null };
  } catch (err) { return { error: err.message }; }
};

// Staff: message one athlete (RPC creates thread + first message).
export const staffMessageAthlete = async (athleteId, body) => {
  try {
    const { data, error } = await supabase.rpc('staff_send_message', {
      p_athlete_id: athleteId, p_body: body
    });
    return error ? { error: error.message } : { threadId: data, error: null };
  } catch (err) { return { error: err.message }; }
};

// Staff: same body to a specific subset (multi-select).
export const staffMessageMany = async (athleteIds, body) => {
  try {
    const { data, error } = await supabase.rpc('staff_send_messages', {
      p_athlete_ids: athleteIds, p_body: body
    });
    return error ? { error: error.message } : { sent: data, error: null };
  } catch (err) { return { error: err.message }; }
};

// Staff: broadcast to every connected athlete.
export const staffBroadcast = async (body) => {
  try {
    const { data, error } = await supabase.rpc('staff_broadcast', { p_body: body });
    return error ? { error: error.message } : { sent: data, error: null };
  } catch (err) { return { error: err.message }; }
};

// Athlete: message a connected staff member (continues their thread).
export const athleteMessageStaff = async (staffId, body) => {
  try {
    const { data, error } = await supabase.rpc('athlete_send_message', {
      p_staff_id: staffId, p_body: body
    });
    return error ? { error: error.message } : { threadId: data, error: null };
  } catch (err) { return { error: err.message }; }
};

// Either side: mark a thread read (RPC upserts message_reads).
export const markThreadRead = async (threadId) => {
  try {
    const { error } = await supabase.rpc('mark_thread_read', { p_thread_id: threadId });
    return error ? { error: error.message } : { error: null };
  } catch (err) { return { error: err.message }; }
};

// Staff compose picker: connected athletes (RPC, RLS-free roster).
export const fetchMessagingRoster = async () => {
  try {
    const { data, error } = await supabase.rpc('messaging_roster');
    if (error) return { roster: [], error: error.message };
    return { roster: data || [], error: null };
  } catch (err) { return { roster: [], error: err.message }; }
};

// Athlete compose picker: connected staff members.
export const fetchMessagingStaff = async () => {
  try {
    const { data, error } = await supabase.rpc('athlete_visible_staff');
    if (error) return { staff: [], error: error.message };
    return { staff: data || [], error: null };
  } catch (err) { return { staff: [], error: err.message }; }
};

// Unread thread count for the signed-in user: a thread is unread when its
// last message is newer than my receipt AND was not sent by me.
export const countUnreadThreads = (threads, myUserId) => {
  if (!threads || !myUserId) return 0;
  return threads.filter(t => {
    if (!t.lastMessageAt) return false;
    if (t.lastMessageSenderId === myUserId) return false;
    const lastRead = t.myLastReadAt ? new Date(t.myLastReadAt).getTime() : 0;
    return new Date(t.lastMessageAt).getTime() > lastRead;
  }).length;
};


// ==========================================
// REMOVE FROM ATHLETES (reverse of Assign Programs)
// Archiving an assignment row removes the program from that athlete's
// private library only — the program row itself (owner, privacy, other
// athletes' assignments) is untouched. Views derive "Program Assignment"
// from active, non-expired assignment rows, so archived rows disappear
// from the athlete's view immediately.
// ==========================================

// All assignments the signed-in coach can see, active & non-expired.
export const fetchVisibleAssignments = async () => {
  try {
    const { data, error } = await supabase
      .from('assignments')
      .select('id, athlete_id, program_id, status, expires_at, assigned_at, athletes(name), programs(name)');
    if (error) return { assignments: [], error: error.message };
    const now = Date.now();
    const active = (data || [])
      .filter(a => a.status === 'active' && a.athletes && a.programs
        && (!a.expires_at || new Date(a.expires_at).getTime() > now))
      .map(a => ({
        assignmentId: a.id,
        athleteId: a.athlete_id,
        athleteName: a.athletes.name,
        programId: a.program_id,
        programName: a.programs.name,
        assignedAt: a.assigned_at
      }))
      .sort((x, y) => x.athleteName.localeCompare(y.athleteName) || x.programName.localeCompare(y.programName));
    return { assignments: active, error: null };
  } catch (err) { return { assignments: [], error: err.message }; }
};

// Archive specific (athleteId, programId) active assignments.
export const archiveAssignments = async (pairs) => {
  // pairs: [{ athleteId, programId }]
  try {
    let updated = 0;
    for (const pair of pairs) {
      const { data, error } = await supabase
        .from('assignments')
        .update({ status: 'archived' })
        .eq('athlete_id', pair.athleteId)
        .eq('program_id', pair.programId)
        .eq('status', 'active')
        .select('id');
      if (error) return { status: 'Error', message: error.message };
      updated += (data || []).length;
    }
    return { status: 'Success', rowsUpdated: updated };
  } catch (err) { return { status: 'Error', message: err.message }; }
};

const api = {
  fetchAthletes, fetchPrograms, fetchLibrary, saveWellnessLog, 
  fetchWellnessLogs, saveScheduleSession, deleteScheduleSession, fetchSchedule, saveMedicalLog, 
  fetchMedicalLogs, fetchLogbookByAthlete, getLogbookByAthlete, getLatestMaxes, 
  getLastLoggedWeight, createAthlete, getAthleteByEmail, saveSession, 
  fetchExerciseLibrary, deleteProgram, saveFullProgram, 
  assignProgramBulk, assignProgramToAthletes, addExerciseToLibrary, 
  deleteExerciseFromLibrary, updateExerciseInLibrary, fetchHelpVideos, 
  updateProgram, updateLogbookEntry, fetchAuditLog, getMediaType, 
  parseProgramsFromRaw,
  fetchShopProducts, fetchMyEntitlements, fetchEntitledPods, fetchMyPods,
  isShopAdmin, adminListShopProducts, adminUpsertShopProduct, 
  adminDeleteShopProduct, adminArchiveShopProduct,
  adminFetchProgramBundle, adminSetProgramBundle, fetchProgramGuidance, programLiveProductCount,
  adminListAthletes, adminListEntitlements, 
  adminGrantEntitlement, adminRevokeEntitlement,
  fetchCurrentAthlete, fetchMyTherapistProfile, upsertMyTherapistProfile,
  fetchClubTherapists, adminAddTherapist, adminSetTherapistActive,
  fetchTherapistSlots, saveTherapistSlot, deleteTherapistSlot,
  bookTreatmentSlot, cancelTreatmentBooking, completeTreatmentBooking,
  fetchMyTreatmentBookings, fetchTherapistBookings, fetchClubTreatmentBookings,
  fetchMyOpenInjuries,
  fetchMessagingThreads, fetchThreadMessages, replyToThread,
  staffMessageAthlete, staffMessageMany, staffBroadcast, athleteMessageStaff,
  markThreadRead, fetchMessagingRoster, fetchMessagingStaff, countUnreadThreads,
  fetchVisibleAssignments, archiveAssignments,
  listSignupTeams, listMyCoachTeams, createCoachTeam, renameCoachTeam,
  listTeamPendingSignups, approveTeamRequest
};
export default api;
