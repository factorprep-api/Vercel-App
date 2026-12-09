import { useState, useEffect, useMemo, memo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import HelpButton from '../components/HelpButton';
import { fetchAthletes, fetchLogbookByAthlete, fetchWellnessLogs, fetchMedicalLogs, fetchCycleLogs, saveMedicalLog, fetchExerciseLibrary, getLatestMaxes, saveAthleteMax } from '../api';
import { getCycleContext, PHASE_STATUS, compositeLevel, buildCycleChartData, getForwardWindow, getTrainingGuidance, getPhase, PHASE_BAND_COLORS, ymd } from '../utils/cycleMath';
import { ArrowLeft, Search, AlertCircle, Heart, Moon, Utensils, HandMetal, Smile, BarChart2, LayoutGrid, Dumbbell, Activity, ShieldAlert, X, Plus, Droplet, TrendingDown, TrendingUp, MoveHorizontal } from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine, ReferenceArea, ComposedChart, Area } from 'recharts';

const COLORS = {
  primaryBlue: '#008ed3', darkText: '#333', bodyGray: '#666', lightBg: '#f5f5f5', cardBg: '#f8fafc',
  border: '#e2e8f0', white: '#ffffff', green: '#16a34a', red: '#dc2626', amber: '#d97706',
  zone1: '#bae0ef', zone2: '#7cc0e3', zone3: '#3da0d7', zone4: '#008ed3', zone5: '#005d8a', 
};

const CACHE_KEY = 'fp_coach_results_v2';

const CORE_LIFTS = {
  backSquat: 'Back Squat With Barbell - (CORE)', deadlift: 'Deadlift With Barbell.v (CORE)', benchPress: 'Bench Press With Barbell - (CORE)',
  shoulderPress: 'Shoulder Press Seated With Barbell - (CORE)', barbellRow: 'Barbell Row On Bench - Back.v (CORE)', latPulldown: 'Lat Pulldown On Machine - Back (CORE)',
};
const CORE_KEYS = ['backSquat', 'deadlift', 'benchPress', 'shoulderPress', 'barbellRow', 'latPulldown'];

const MULTIPLIER_EXERCISES = {
  'Front Squat': 'backSquat', 'Overhead Squat': 'backSquat', 'Trap Bar Deadlift': 'deadlift', 'Romanian Deadlift': 'deadlift',
  'Incline Bench Press': 'benchPress', 'Push Press': 'shoulderPress', 'Arnold Press': 'shoulderPress', 'Bent-Over Row': 'barbellRow',
  'Pull-Up': 'latPulldown', 'Chin-Up': 'latPulldown',
};

const MULTIPLIERS = {
  'Front Squat': 0.85, 'Overhead Squat': 0.80, 'Trap Bar Deadlift': 1.05, 'Romanian Deadlift': 0.90, 'Incline Bench Press': 0.85,
  'Push Press': 0.85, 'Arnold Press': 0.80, 'Bent-Over Row': 0.95, 'Pull-Up': 0.75, 'Chin-Up': 0.75,
};

function getIntensityZone(pct) {
  const num = parseFloat(pct);
  if (isNaN(num)) return null;
  if (num < 70) return 0; if (num < 80) return 1; if (num < 85) return 2; if (num < 90) return 3; return 4;
}

const ZONE_LABELS = ['<70%', '70-80%', '80-85%', '85-90%', '90%+'];
const ZONE_COLORS = [COLORS.zone1, COLORS.zone2, COLORS.zone3, COLORS.zone4, COLORS.zone5];

function normalizeExerciseName(exercise) {
  if (!exercise) return ''; return exercise.toLowerCase().replace(/[.-]/g, '').replace(/\s+/g, ' ').trim();
}

function findCoreMatch(exercise) {
  if (!exercise) return null;
  const normalized = normalizeExerciseName(exercise);
  for (const [key, fullName] of Object.entries(CORE_LIFTS)) {
    const coreNormalized = normalizeExerciseName(fullName);
    if (normalized.includes(coreNormalized.split(' ')[0])) return key;
  }
  return null;
}

function calcSetVolume(entry, maxesByAthlete = {}) {
  // Each logbook row IS one set (the row-per-set write), so default to 1.
  // Entries from fetchLogbookByAthlete carry wt (weight) and no sets field.
  const sets = parseInt(entry.sets) || 1;
  const reps = parseInt(entry.reps) || 0;
  const pct = parseFloat(entry.percentIntensity || entry.intensity || 0) / 100;
  let weightPerRep = parseFloat(entry.weight ?? entry.wt) || 0;
  
  if (!weightPerRep && pct) {
    const exercise = entry.exercise || '';
    const athleteName = entry.name || '';
    const coreKey = findCoreMatch(exercise);
    let oneRM = 0;
    if (coreKey && maxesByAthlete[athleteName]?.[coreKey]) {
      oneRM = maxesByAthlete[athleteName][coreKey];
    } else if (MULTIPLIER_EXERCISES[exercise]) {
      const coreKey = MULTIPLIER_EXERCISES[exercise];
      const baseMax = maxesByAthlete[athleteName]?.[coreKey] || 0;
      oneRM = baseMax * (MULTIPLIERS[exercise] || 0.9);
    }
    if (oneRM) weightPerRep = pct * oneRM;
  }
  if (!sets || !reps || !weightPerRep) return 0;
  return sets * reps * weightPerRep;
}

function getWeekKey(dateStr) {
  if (!dateStr) return '1970-01-01';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '1970-01-01';
  const monday = new Date(d);
  monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  const y = monday.getFullYear();
  const m = String(monday.getMonth() + 1).padStart(2, '0');
  const day = String(monday.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function fmt(n) { return Math.round(n).toLocaleString(); }

export default function CoachResults() {
  const { userEmail: coachEmail, isLoading: authLoading } = useAuth();
  const navigate = useNavigate();

  const [mainTab, setMainTab] = useState('wellness'); 

  // PERFORMANCE STATE
  const [athletes, setAthletes] = useState([]);
  const [selectedAthlete, setSelectedAthlete] = useState('all');
  const [dateRange, setDateRange] = useState({ start: '', end: '' });
  const [maxes, setMaxes] = useState([]);
  const [logbook, setLogbook] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showLogbook, setShowLogbook] = useState(false);

  // SET 1RM MODAL STATE (Performance Engine)
  const [showMaxModal, setShowMaxModal] = useState(false);
  const [maxExercises, setMaxExercises] = useState([]);
  const [maxExerciseSel, setMaxExerciseSel] = useState('');
  const [maxValueInput, setMaxValueInput] = useState('');
  const [maxDateInput, setMaxDateInput] = useState(new Date().toISOString().split('T')[0]);
  const [maxSaving, setMaxSaving] = useState(false);
  const [currentMaxes, setCurrentMaxes] = useState({});
  // Exercise picker search (same algorithm as the Exercise Library)
  const [maxSearchQuery, setMaxSearchQuery] = useState('');
  const [debouncedMaxSearch, setDebouncedMaxSearch] = useState('');
  const [showMaxDropdown, setShowMaxDropdown] = useState(false);

  // WELLNESS & MEDICAL STATE
  const [wellnessRoster, setWellnessRoster] = useState([]);
  const [teamWellnessHistory, setTeamWellnessHistory] = useState([]);
  const [wellnessLoading, setWellnessLoading] = useState(true);
  const [wellnessViewMode, setWellnessViewMode] = useState('grid');
  const [wellnessSearch, setWellnessSearch] = useState('');
  const [activeWellnessMetric, setActiveWellnessMetric] = useState('grip');
  const [selectedChartUser, setSelectedChartUser] = useState('team');
  const [wellnessTimeRange, setWellnessTimeRange] = useState('week');
  
  const [medicalModalOpen, setMedicalModalOpen] = useState(false);
  const [selectedMedicalAthlete, setSelectedMedicalAthlete] = useState(null);
  const [medFormStatus, setMedFormStatus] = useState('');
  const [medFormNotes, setMedFormNotes] = useState('');
  const [medSaving, setMedSaving] = useState(false);

  // CYCLE TRACKING STATE (v1.6.0) — per-athlete context arrives attached
  // to each wellnessRoster row as `cycle` (null when not tracking).
  const [cycleModalAthlete, setCycleModalAthlete] = useState(null);

  useEffect(() => {
    if (!coachEmail) return;
    loadData();
  }, [coachEmail]);

  async function loadData() {
    setError(null);
    try {
      const cached = localStorage.getItem(CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        setAthletes(parsed.athletes || []);
        setMaxes(parsed.maxes || []);
        setLogbook(parsed.logbook || []);
        setLoading(false);
      }
    } catch (e) { console.warn('Cache read failed:', e); }

    try {
      const athRes = await fetchAthletes();
      const rawAthletes = athRes.athletes || [];
      let athleteList = [];
      if (rawAthletes.length > 1) {
      const headers = rawAthletes[0];
      const nameIdx = headers.findIndex(h => {
        const s = String(h).toLowerCase();
        return s.includes('name') || s.includes('athlete');
      });
      const nameCol = nameIdx > -1 ? nameIdx : 0; 

      athleteList = rawAthletes.slice(1).map(row => {
      if (!row) return null;
      const obj = {}; 
      headers.forEach((h, i) => { obj[h] = row[i]; });
      obj.name = String(row[nameCol] || '').trim(); // Reliable grab
      return obj;
      }).filter(a => a && a.name);
      }

      const maxesByName = {};
      athleteList.forEach(a => {
        maxesByName[a.name] = {
          backSquat: parseFloat(a['Back Squat With Barbell - (CORE)']) || 0, deadlift: parseFloat(a['Deadlift With Barbell.v (CORE)']) || 0,
          benchPress: parseFloat(a['Bench Press With Barbell - (CORE)']) || 0, shoulderPress: parseFloat(a['Shoulder Press Seated With Barbell - (CORE)']) || 0,
          barbellRow: parseFloat(a['Barbell Row On Bench - Back.v (CORE)']) || 0, latPulldown: parseFloat(a['Lat Pulldown On Machine - Back (CORE)']) || 0,
        };
      });

      const results = await Promise.all( athleteList.map((a) => fetchLogbookByAthlete(a.name).then((res) => (res.data || []).map((e) => ({ ...e, name: a.name, maxes: maxesByName[a.name] }))).catch(() => [])) );
      setAthletes(athleteList); setMaxes(athleteList); setLogbook(results.flat()); setLoading(false);
    } catch { setLoading(false); }
  }

  useEffect(() => {
    if (selectedAthlete === 'all') {
      const cached = localStorage.getItem(CACHE_KEY);
      if (cached) {
        try { setLogbook(JSON.parse(cached).logbook || []); } catch {}
      }
    }
  }, [selectedAthlete]);

  useEffect(() => {
    loadWellnessAndMedical();
  }, []);

  // === SET 1RM (Performance Engine) ===
  async function openMaxModal() {
    setShowMaxModal(true);
    setMaxExerciseSel('');
    setMaxValueInput('');
    setMaxDateInput(new Date().toISOString().split('T')[0]);
    setMaxSearchQuery('');
    setDebouncedMaxSearch('');
    setShowMaxDropdown(false);
    try {
      // Only exercises with the weight/1RM (Epley) formula enabled can take a 1RM.
      // Name + muscle/category are kept so the picker search matches exactly like
      // the Exercise Library.
      const lib = await fetchExerciseLibrary();
      setMaxExercises(lib.filter(e => e.isEpley).map(e => ({ name: e.name, muscle: e.muscle })).sort((a, b) => a.name.localeCompare(b.name)));
      const maxRes = await getLatestMaxes(selectedAthlete);
      setCurrentMaxes(maxRes.status === 'Success' ? (maxRes.maxes || {}) : {});
    } catch { setMaxExercises([]); }
  }

  // 300ms debounce — same timing as the exercise library
  useEffect(() => {
    const t = setTimeout(() => setDebouncedMaxSearch(maxSearchQuery), 300);
    return () => clearTimeout(t);
  }, [maxSearchQuery]);

  // Multi-token AND search (name OR muscle), exactly like the Exercise Library
  const filteredMaxExercises = useMemo(() => {
    if (debouncedMaxSearch.length < 2) return maxExercises;
    const tokens = debouncedMaxSearch.toLowerCase().split(/\s+/);
    return maxExercises.filter(e => {
      const n = e.name.toLowerCase();
      const m = (e.muscle || '').toLowerCase();
      return tokens.every(t => n.includes(t) || m.includes(t));
    });
  }, [debouncedMaxSearch, maxExercises]);

  async function handleSaveMax() {
    if (!maxExerciseSel) { alert('Please select an exercise.'); return; }
    const val = parseFloat(maxValueInput);
    if (!Number.isFinite(val) || val <= 0) { alert('Please enter a valid 1RM value.'); return; }
    setMaxSaving(true);
    try {
      const res = await saveAthleteMax(selectedAthlete, maxExerciseSel, val, maxDateInput);
      if (res.status === 'Success') {
        setCurrentMaxes(prev => ({ ...prev, [maxExerciseSel]: Math.round(val * 10) / 10 }));
        setShowMaxModal(false);
        setMaxExerciseSel('');
        setMaxValueInput('');
        setMaxSearchQuery('');
        setDebouncedMaxSearch('');
      } else {
        alert('Save failed: ' + (res.message || 'Unknown error'));
      }
    } catch { alert('Network error. Please try again.'); }
    setMaxSaving(false);
  }

  async function loadWellnessAndMedical() {
    setWellnessLoading(true);
    try {
      const athRes = athletes.length > 0 ? { athletes } : await fetchAthletes();
      const [wellnessData, medicalData, cycleData] = await Promise.all([ fetchWellnessLogs(), fetchMedicalLogs(), fetchCycleLogs() ]);
      const rawAthletes = athRes.athletes || [];
      const logs = wellnessData.data || [];
      const medLogs = medicalData.data || [];

      // Group cycle entries per athlete (opt-in menstrual cycle tracking)
      const cyclesByAthlete = {};
      (cycleData.data || []).slice(1).forEach(r => {
        if (!r || !r[0]) return;
        const athName = String(r[2] || '').trim();
        if (!athName) return;
        if (!cyclesByAthlete[athName]) cyclesByAthlete[athName] = [];
        cyclesByAthlete[athName].push({ entryDate: String(r[0]).split('T')[0], entryKind: r[3] || 'period_start' });
      });
      
      const medByAthlete = {};
      if (medLogs.length > 1) {
        medLogs.slice(1).forEach(m => {
          if (!m || !m[0]) return;
          const athName = String(m[2]).trim();
          if(!medByAthlete[athName]) medByAthlete[athName] = [];
          let d = new Date(m[0]);
          if (isNaN(d.getTime())) d = new Date();
          medByAthlete[athName].push({
            dateStr: d.toLocaleDateString(), rawDate: d,
            bodyPart: m[3], pain: m[4], mechanism: m[5], status: m[6], notes: m[7], isResolved: m[8] === 'Yes',
            loggedBy: m[11] || ''  // v1.10.0: staff clinical-update trail
          });
        });
      }

      const parsedLogs = [];
      if (logs.length > 1) {
        logs.slice(1).forEach(r => {
          if (!r || !r[0]) return;
          let d = new Date(r[0]);
          if (isNaN(d.getTime())) d = new Date();
          parsedLogs.push({
            date: d.toLocaleDateString('en-US', {weekday: 'short'}), rawDate: d, athlete: String(r[2]).trim(),
            grip: Number(r[3]) || 0, feeling: Number(r[4]) || 0, soreness: Number(r[5]) || 0, sleep: Number(r[6]) || 0, nutrition: Number(r[7]) || 0
          });
        });
      }

      const logsByAthlete = {};
      parsedLogs.forEach(l => { if (!logsByAthlete[l.athlete]) logsByAthlete[l.athlete] = []; logsByAthlete[l.athlete].push(l); });
      Object.values(logsByAthlete).forEach(arr => arr.sort((a,b) => a.rawDate - b.rawDate));

      // Find column indices dynamically
      const headers = rawAthletes[0] || [];
      const nameIdx = headers.findIndex(h => {
        const s = String(h).toLowerCase();
        return s.includes('name') || s.includes('athlete');
      });
      const nameCol = nameIdx > -1 ? nameIdx : 0;

      const roster = [];
      for (let i = 1; i < rawAthletes.length; i++) {
        const row = rawAthletes[i];
        if (!row) continue;
        const name = String(row[nameCol] || '').trim();
        // v1.5.1: no pod filter on coach rosters — pods now gate the ATHLETE's
        // own UI (purchasable via the shop), never the coach's view of their
        // athletes. Wellness fields are simply null when not logged.
        if (name) {
          const athLogs = logsByAthlete[name] || [];
          const latest = athLogs.length > 0 ? athLogs[athLogs.length - 1] : null;

          // Check if latest log is actually from TODAY — compare LOCAL calendar
          // days. rawDate is local midnight, so toISOString() would shift it back
          // a day in UTC+ timezones and today's log would never register.
          const todayYMD = ymd(new Date());
          const latestYMD = latest && latest.rawDate ? ymd(latest.rawDate) : null;
          const isTodayLog = latestYMD === todayYMD;

          const todayLog = isTodayLog ? latest : { grip: null, feeling: null, soreness: null, sleep: null, nutrition: null };

          let isFatigued = false;
          if (todayLog.feeling != null && (todayLog.feeling <= 4 || (todayLog.soreness != null && todayLog.soreness >= 5) || (todayLog.sleep != null && todayLog.sleep <= 5.5))) {
            isFatigued = true;
          }

          // Personal grip baseline: the athlete's best-ever logged grip (kg) and
          // how many grip logs they have. Colors the readiness grid relative to
          // the individual's own max instead of absolute population cutoffs.
          const gripLogs = athLogs.filter(l => l.grip != null && l.grip > 0);
          const gripMax = gripLogs.reduce((max, l) => (l.grip > max ? l.grip : max), 0);
          const gripLogCount = gripLogs.length;

          let medicalStatus = 'Fully Fit';
          let activeInjury = null;
          const athMed = medByAthlete[name] || [];
          athMed.sort((a,b) => b.rawDate - a.rawDate); 
          
          if (athMed.length > 0 && !athMed[0].isResolved) {
            medicalStatus = athMed[0].status;
            activeInjury = athMed[0];
          }

          roster.push({
            id: i, 
            name: name, 
            grip: todayLog.grip, 
            feeling: todayLog.feeling, 
            soreness: todayLog.soreness, 
            sleep: todayLog.sleep, 
            nutrition: todayLog.nutrition,
            isTodayLog,
            // grip baseline for max-relative coloring (see getColorClass)
            gripMax, 
            gripLogCount,
            status: isFatigued ? 'fatigued' : 'normal',
            medicalStatus, 
            activeInjury, 
            medicalHistory: athMed, 
            history: athLogs,
            // v1.6.0: opt-in cycle context (null when the athlete isn't tracking)
            cycle: getCycleContext(cyclesByAthlete[name] || [])
          });
        }
      }
      
      // THE NEW SMART SORTING LOGIC
      const sortedRoster = roster.sort((a, b) => {
        const getPriority = (ath) => {
          if (ath.medicalStatus === 'Cannot Train' || ath.medicalStatus === 'Cannot Train (Full Rehab)') return 1;
          if (ath.medicalStatus === 'Modified Training') return 2;
          if (ath.status === 'fatigued') return 3;
          return 4;
        };
        const diff = getPriority(a) - getPriority(b);
        if (diff !== 0) return diff;
        return a.name.localeCompare(b.name);
      });
      
      setWellnessRoster(sortedRoster);
      if (sortedRoster.length === 0) setMainTab('performance');

      const teamHistoryMap = {};
      parsedLogs.forEach(l => {
        const d = l.rawDate.toLocaleDateString();
        if(!teamHistoryMap[d]) teamHistoryMap[d] = { rawDate: l.rawDate, date: l.date, count: 0, grip: 0, feeling: 0, soreness: 0, sleep: 0, nutrition: 0 };
        teamHistoryMap[d].grip += l.grip; teamHistoryMap[d].feeling += l.feeling; teamHistoryMap[d].soreness += l.soreness; teamHistoryMap[d].sleep += l.sleep; teamHistoryMap[d].nutrition += l.nutrition; teamHistoryMap[d].count += 1;
      });
      const teamHistory = Object.values(teamHistoryMap).map(day => ({
        date: day.rawDate.toLocaleDateString('en-US', {month: 'short', day: 'numeric'}), rawDate: day.rawDate, grip: day.grip / day.count, feeling: day.feeling / day.count, soreness: day.soreness / day.count, sleep: day.sleep / day.count, nutrition: day.nutrition / day.count,
      })).sort((a,b) => a.rawDate - b.rawDate);

      setTeamWellnessHistory(teamHistory);
    } catch {}
    setWellnessLoading(false);
  }

  const filteredLogbook = useMemo(() => {
    let entries = logbook;
    if (selectedAthlete !== 'all') entries = entries.filter((e) => e.name === selectedAthlete);
    if (dateRange.start || dateRange.end) {
      const start = dateRange.start ? new Date(dateRange.start) : null;
      const end = dateRange.end ? new Date(dateRange.end) : null;
      entries = entries.filter((e) => {
        if (!e.date) return false;
        const d = new Date(e.date);
        if (start && d < start) return false;
        if (end && d > end) return false;
        return true;
      });
    }
    return entries;
  }, [logbook, selectedAthlete, dateRange]);

  const filteredMaxes = useMemo(() => {
    if (selectedAthlete === 'all') return maxes;
    return maxes.filter((m) => m.name === selectedAthlete);
  }, [maxes, selectedAthlete]);

  const maxesByAthlete = useMemo(() => {
    const map = {};
    filteredMaxes.forEach(a => {
      map[a.name] = {
        backSquat: parseFloat(a['Back Squat With Barbell - (CORE)']) || 0, deadlift: parseFloat(a['Deadlift With Barbell.v (CORE)']) || 0,
        benchPress: parseFloat(a['Bench Press With Barbell - (CORE)']) || 0, shoulderPress: parseFloat(a['Shoulder Press Seated With Barbell - (CORE)']) || 0,
        barbellRow: parseFloat(a['Barbell Row On Bench - Back.v (CORE)']) || 0, latPulldown: parseFloat(a['Lat Pulldown On Machine - Back (CORE)']) || 0,
      };
    });
    return map;
  }, [filteredMaxes]);

  const memoizedLogbook = useMemo(() => {
    return filteredLogbook.map(e => ({
      ...e,
      _volume: calcSetVolume(e, maxesByAthlete),
      _zone: getIntensityZone(e.percentIntensity || e.intensity),
    }));
  }, [filteredLogbook, maxesByAthlete]);

  const logbookByAthlete = useMemo(() => {
    const map = {};
    memoizedLogbook.forEach(e => {
      if (!map[e.name]) map[e.name] = [];
      map[e.name].push(e);
    });
    return map;
  }, [memoizedLogbook]);

  const summary = useMemo(() => {
    const entries = memoizedLogbook;
    if (!entries.length) return { totalVolume: 0, sessions: 0, volAt85: 0, avgPerWeek: 0, weeksCovered: 0, zoneVolumes: [0,0,0,0,0] };
    const sessionDays = new Set(entries.map((e) => e.date));
    const zoneVolumes = [0, 0, 0, 0, 0];
    let totalVolume = 0;
    entries.forEach((e) => {
      totalVolume += e._volume;
      if (e._zone !== null) zoneVolumes[e._zone] += e._volume;
    });
    const volAt85Plus = zoneVolumes[3] + zoneVolumes[4];
    const pctAt85Plus = totalVolume > 0 ? (volAt85Plus / totalVolume) * 100 : 0;
    const weekKeys = new Set(entries.map((e) => getWeekKey(e.date)));
    const avgPerWeek = sessionDays.size / (weekKeys.size || 1);
    return { totalVolume, sessions: sessionDays.size, volAt85Plus, pctAt85Plus, avgPerWeek, weeksCovered: weekKeys.size || 1, zoneVolumes };
  }, [memoizedLogbook]);

  const weeklyFrequency = useMemo(() => {
    const weekMap = {};
    memoizedLogbook.forEach((e) => {
      const wk = getWeekKey(e.date);
      if (!weekMap[wk]) weekMap[wk] = { week: wk, sessions: new Set(), volume: 0 };
      weekMap[wk].sessions.add(e.date); weekMap[wk].volume += e._volume;
    });
    return Object.values(weekMap).sort((a, b) => a.week.localeCompare(b.week)).map((w) => ({ ...w, sessionCount: w.sessions.size }));
  }, [memoizedLogbook]);

  const progressionData = useMemo(() => {
    const weekMap = {};
    filteredLogbook.forEach((e) => {
      const wk = getWeekKey(e.date);
      if (!wk) return;
      if (!weekMap[wk]) weekMap[wk] = { week: wk };
      const coreKey = findCoreMatch(e.exercise);
      if (coreKey) {
        // Each logbook row IS one set (the row-per-set write) - the sets
        // field does not exist on these entries, so default to 1 or the
        // estimated 1RM progression chart never computes.
        const sets = parseInt(e.sets) || 1; const reps = parseInt(e.reps) || 0; const pct = parseFloat(e.percentIntensity || e.intensity || 0) / 100;
        if (sets && reps && pct) {
          const weightPerRep = parseFloat(e.weight) || (pct * (maxesByAthlete[e.name]?.[coreKey] || 0));
          if (weightPerRep) {
            const est1RM = weightPerRep / (1 + 0.0333 * reps);
            if (est1RM > (weekMap[wk][coreKey] || 0)) weekMap[wk][coreKey] = est1RM;
          }
        }
      }
    });
    return Object.values(weekMap).sort((a, b) => a.week.localeCompare(b.week));
  }, [filteredLogbook, maxesByAthlete]);

  const comparisonMatrix = useMemo(() => {
    if (selectedAthlete !== 'all') return [];
    return athletes.map((a) => {
      const entries = logbookByAthlete[a.name] || [];
      const sessionDays = new Set(entries.map((e) => e.date));
      const weekKeys = new Set(entries.map((e) => getWeekKey(e.date)));
      let totalVol = 0; let vol85 = 0;
      entries.forEach((e) => {
        totalVol += e._volume;
        const pct = parseFloat(e.percentIntensity || e.intensity || 0); if (pct >= 85) vol85 += e._volume;
      });
      return { name: a.name, sessions: sessionDays.size, avgPerWeek: sessionDays.size / (weekKeys.size || 1), totalVol, pctAt85: totalVol > 0 ? (vol85 / totalVol) * 100 : 0 };
    }).filter((a) => a.sessions > 0);
  }, [athletes, logbookByAthlete, selectedAthlete]);

  function exportCSV() {
    const headers = ['Athlete', 'Date', 'Exercise', 'Sets', 'Reps', '% Intensity', 'Tempo', 'Rest', 'Weight(kg)', 'Set Volume(kg)'];
    const rows = filteredLogbook.map((e) => [ e.name || '', e.date || '', e.exercise || '', e.sets || 1, e.reps || '', e.percentIntensity || e.intensity || '', e.tempo || '', e.rest || '', e.weight || '', Math.round(calcSetVolume(e, maxesByAthlete)) ]);
    const csv = [headers, ...rows].map((r) => r.map((c) => `"${c}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `factorprep_coach_results_${new Date().toISOString().split('T')[0]}.csv`; a.click(); URL.revokeObjectURL(url);
  }

  const getColorClass = (val, type, athlete) => {
    if (type === 'soreness') { if (val <= 1) return 'status-green'; if (val >= 5) return 'status-red'; return 'status-amber'; }
    if (val === 0) return 'status-amber'; 
    if (type === 'grip') {
      // Grip strength is individual-specific: color relative to the athlete's
      // own best-ever log, not absolute population cutoffs.
      // >=90% of best -> green, 80-90% -> amber, <80% -> red.
      if (!athlete || !athlete.gripMax || athlete.gripLogCount < 2) return ''; // neutral (no meaningful baseline)
      const pct = (val / athlete.gripMax) * 100;
      if (pct >= 90) return 'status-green';
      if (pct < 80) return 'status-red';
      return 'status-amber';
    }
    if (type === 'sleep') { if (val >= 7.5) return 'status-green'; if (val <= 5.5) return 'status-red'; return 'status-amber'; }
    if (val >= 8) return 'status-green'; if (val <= 4) return 'status-red'; return 'status-amber';
  };

  const filteredWellnessRoster = useMemo(() => wellnessRoster.filter(p => p.name.toLowerCase().includes(wellnessSearch.toLowerCase())), [wellnessRoster, wellnessSearch]);
  const wellnessChartData = useMemo(() => {
    const baseData = selectedChartUser === 'team' ? teamWellnessHistory : (wellnessRoster.find(a => a.id.toString() === selectedChartUser)?.history || []);
    if (!baseData.length) return baseData;
    if (selectedChartUser !== 'team') {
      const today = new Date();
      const cutoff = new Date(today);
      if (wellnessTimeRange === 'week') cutoff.setDate(today.getDate() - 7);
      else if (wellnessTimeRange === 'month') cutoff.setDate(today.getDate() - 30);
      else if (wellnessTimeRange === 'season') cutoff.setDate(today.getDate() - 90);
      const grouped = {};
      baseData.filter(d => d.rawDate >= cutoff).forEach(d => {
        const key = ymd(d.rawDate); // local calendar day, consistent with isTodayLog
        if (!grouped[key]) grouped[key] = { ...d, count: 1 };
        else { grouped[key].grip += d.grip; grouped[key].feeling += d.feeling; grouped[key].soreness += d.soreness; grouped[key].sleep += d.sleep; grouped[key].nutrition += d.nutrition; grouped[key].count += 1; }
      });
      return Object.values(grouped).map(day => ({
        date: day.rawDate.toLocaleDateString('en-US', {month: 'short', day: 'numeric'}), rawDate: day.rawDate,
        grip: day.grip / day.count, feeling: day.feeling / day.count,
        soreness: day.soreness / day.count, sleep: day.sleep / day.count, nutrition: day.nutrition / day.count,
      })).sort((a, b) => a.rawDate - b.rawDate);
    }
    const today = new Date();
    const cutoff = new Date(today);
    if (wellnessTimeRange === 'week') cutoff.setDate(today.getDate() - 7);
    else if (wellnessTimeRange === 'month') cutoff.setDate(today.getDate() - 30);
    else if (wellnessTimeRange === 'season') cutoff.setDate(today.getDate() - 90);
    return baseData.filter(d => d.rawDate >= cutoff);
  }, [teamWellnessHistory, wellnessRoster, selectedChartUser, wellnessTimeRange]);

  const avgGrip = wellnessChartData.length ? (wellnessChartData.reduce((acc, curr) => acc + curr.grip, 0) / wellnessChartData.length).toFixed(1) : 0;
  const avgFeeling = wellnessChartData.length ? (wellnessChartData.reduce((acc, curr) => acc + curr.feeling, 0) / wellnessChartData.length).toFixed(1) : 0;
  const avgSoreness = wellnessChartData.length ? (wellnessChartData.reduce((acc, curr) => acc + curr.soreness, 0) / wellnessChartData.length).toFixed(1) : 0;
  const avgSleep = wellnessChartData.length ? (wellnessChartData.reduce((acc, curr) => acc + curr.sleep, 0) / wellnessChartData.length).toFixed(1) : 0;
  const avgNutrition = wellnessChartData.length ? (wellnessChartData.reduce((acc, curr) => acc + curr.nutrition, 0) / wellnessChartData.length).toFixed(1) : 0;

  // v1.6.0: the Cycle column only renders when at least one tracked athlete exists —
  // otherwise the Readiness Grid is identical to pre-cycle-tracking.
  const hasCycleData = filteredWellnessRoster.some(p => p.cycle);

  const openMedicalModal = (athlete) => {
    setSelectedMedicalAthlete(athlete);
    setMedFormStatus(athlete.activeInjury ? athlete.activeInjury.status : 'Fully Fit (Cleared)');
    setMedFormNotes('');
    setMedicalModalOpen(true);
  };

  const handleSaveMedical = async () => {
    setMedSaving(true);
    const bodyPart = selectedMedicalAthlete.activeInjury ? selectedMedicalAthlete.activeInjury.bodyPart : 'General Update';
    const isResolved = medFormStatus === 'Fully Fit (Cleared)' ? 'Yes' : 'No';
    const payload = {
      email: coachEmail, athlete: selectedMedicalAthlete.name, bodyPart: bodyPart, pain: 0,
      mechanism: 'Coach/Physio Update', trainingStatus: medFormStatus, notes: medFormNotes, isResolved: isResolved
    };
    try {
      await saveMedicalLog(payload); setMedicalModalOpen(false); loadWellnessAndMedical(); 
    } catch {}
    setMedSaving(false);
  };

  if (authLoading) return <div style={{ ...styles.page, display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '60vh' }}><p style={{ color: COLORS.bodyGray, fontSize: '15px' }}>Loading...</p></div>;
  if (!coachEmail) return <div style={{ ...styles.page, display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '60vh' }}><p style={{ color: COLORS.bodyGray, fontSize: '15px' }}>Please log in to view results.</p></div>;

  const maxFreq = Math.max(...weeklyFrequency.map((w) => w.sessionCount), 1);

  return (
    <div style={{ ...styles.page, fontFamily: '"Roboto Flex", "Roboto", sans-serif' }}>
      <style>{`
        .cr-toggle-bg { display: flex; background: #e2e8f0; padding: 4px; border-radius: 8px; margin-bottom: 24px; display: inline-flex; }
        .cr-toggle-btn { display: flex; align-items: center; gap: 6px; padding: 8px 16px; border: none; background: transparent; border-radius: 6px; font-weight: 600; font-size: 14px; color: #64748b; cursor: pointer; transition: all 0.2s; }
        .cr-toggle-btn.active { background: #fff; color: #008ed3; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
        .cr-search-box { display: flex; align-items: center; background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 16px; width: 300px; margin-bottom: 24px; }
        .cr-search-box input { border: none; outline: none; margin-left: 8px; width: 100%; font-size: 14px; }
        .cr-grid-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05); overflow-x: auto; margin-bottom: 24px; }
        .cr-table { width: 100%; border-collapse: collapse; text-align: center; }
        .cr-table th { padding: 16px; background: #f8fafc; color: #64748b; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; border-bottom: 2px solid #e2e8f0; }
        .cr-table td { padding: 12px 16px; border-bottom: 1px solid #f1f5f9; font-weight: 600; font-size: 15px; }
        .cr-athlete-name { display: flex; align-items: center; gap: 12px; text-align: left; font-weight: 700; color: #0f172a; font-size: 15px; cursor: pointer; }
        .cr-avatar { width: 32px; height: 32px; border-radius: 50%; background: #008ed3; color: #fff; display: flex; align-items: center; justify-content: center; font-size: 14px; font-weight: bold; text-transform: uppercase; }
        .status-badge { display: inline-flex; align-items: center; justify-content: center; padding: 6px 12px; border-radius: 6px; font-weight: 700; width: 100%; }
        .status-green { background-color: #d1fae5; color: #059669; }
        .status-amber { background-color: #fef3c7; color: #d97706; }
        .status-red { background-color: #fee2e2; color: #dc2626; border: 1px solid #fca5a5; }
        .cr-alert-row { background-color: #fff1f2 !important; }
        .cr-metrics { display: grid; grid-template-columns: repeat(5, 1fr); gap: 16px; margin-bottom: 24px; }
        @media (max-width: 768px) { .cr-metrics { grid-template-columns: repeat(2, 1fr); } }
        .cr-metric-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; cursor: pointer; transition: all 0.2s ease; text-align: left; }
        .cr-metric-card:hover { border-color: #cbd5e1; }
        .cr-metric-card.active-grip { background: #eff6ff; border-color: #bfdbfe; box-shadow: 0 0 0 2px #3b82f6; }
        .cr-metric-card.active-feeling { background: #e0f2fe; border-color: #bae6fd; box-shadow: 0 0 0 2px #0ea5e9; }
        .cr-metric-card.active-soreness { background: #fef2f2; border-color: #fecaca; box-shadow: 0 0 0 2px #ef4444; }
        .cr-metric-card.active-sleep { background: #eef2ff; border-color: #e0e7ff; box-shadow: 0 0 0 2px #6366f1; }
        .cr-metric-card.active-nutrition { background: #ecfdf5; border-color: #d1fae5; box-shadow: 0 0 0 2px #10b981; }
        .cr-metric-label { display: flex; align-items: center; gap: 8px; color: #64748b; font-size: 12px; font-weight: 700; text-transform: uppercase; margin-bottom: 8px; }
        .cr-metric-value { font-size: 24px; font-weight: 900; color: #0f172a; }
        .cr-metric-unit { font-size: 14px; font-weight: 500; color: #94a3b8; margin-left: 4px; }
        .cr-chart-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; box-shadow: 0 1px 2px rgba(0,0,0,0.05); }
        .cr-select { padding: 8px 16px; border-radius: 8px; border: 1px solid #e2e8f0; background: #f8fafc; font-size: 14px; font-weight: 600; cursor: pointer; outline: none; }
        .modal-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(15,23,42,0.8); display: flex; justify-content: center; align-items: center; z-index: 1000; padding: 16px; }
        .modal-content { background: white; border-radius: 16px; width: 100%; max-width: 500px; padding: 24px; box-shadow: 0 20px 40px rgba(0,0,0,0.2); max-height: 90vh; overflow-y: auto; }
      `}</style>

      <div style={styles.titleWrapper}>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: '20px' }}>
          <button onClick={() => navigate(-1)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#008ed3', padding: 0, display: 'flex', marginRight: '12px' }}>
            <ArrowLeft size={28} />
          </button>
          <h2 style={{ fontSize: '24px', color: '#0f172a', fontWeight: '700', margin: 0, fontFamily: 'system-ui, -apple-system, sans-serif' }}>
            Coach Results
          </h2>
        </div>
        <div style={{ display: 'flex', gap: '8px', marginBottom: '24px' }}>
          <button onClick={() => setMainTab('performance')} style={{ padding: '10px 20px', borderRadius: '8px', border: 'none', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: '700', cursor: 'pointer', backgroundColor: mainTab === 'performance' ? '#008ed3' : '#e2e8f0', color: mainTab === 'performance' ? 'white' : '#64748b' }}>
            <Dumbbell size={18} /> Performance Engine
          </button>
          <button onClick={() => setMainTab('wellness')} style={{ padding: '10px 20px', borderRadius: '8px', border: 'none', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: '700', cursor: 'pointer', backgroundColor: mainTab === 'wellness' ? '#0ea5e9' : '#e2e8f0', color: mainTab === 'wellness' ? 'white' : '#64748b' }}>
            <Activity size={18} /> Wellness Center
          </button>
        </div>
      </div>

      {mainTab === 'performance' && (
        <div>
          <div style={styles.card}>
            <div style={styles.filterRow}>
              <div style={styles.filterGroup}>
                <label style={styles.label}>Athlete</label>
                <select value={selectedAthlete} onChange={(e) => setSelectedAthlete(e.target.value)} style={styles.select}>
                  <option value="all">All Athletes</option>
                  {athletes.map((a, i) => <option key={i} value={a.name}>{a.name}</option>)}
                </select>
              </div>
              {selectedAthlete !== 'all' && (
                <div style={styles.filterGroup}>
                  <label style={styles.label}>1RM</label>
                  <button onClick={openMaxModal} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: COLORS.primaryBlue, color: COLORS.white, border: 'none', borderRadius: '8px', padding: '8px 16px', fontSize: '14px', fontWeight: '700', cursor: 'pointer' }}>
                    <Plus size={16} /> Set 1RM
                  </button>
                </div>
              )}
              <div style={styles.filterGroup}>
                <label style={styles.label}>From</label>
                <input type="date" value={dateRange.start} onChange={(e) => setDateRange((p) => ({ ...p, start: e.target.value }))} style={styles.input} />
              </div>
              <div style={styles.filterGroup}>
                <label style={styles.label}>To</label>
                <input type="date" value={dateRange.end} onChange={(e) => setDateRange((p) => ({ ...p, end: e.target.value }))} style={styles.input} />
              </div>
                          <div style={{ ...styles.filterActions }}>
                <button style={styles.btnSecondary} onClick={exportCSV}>Export CSV</button>
                <button
                  onClick={() => navigate('/audit')}
                  style={{
                    background: '#fff',
                    border: '1px solid #008ed3',
                    color: '#008ed3',
                    fontSize: '12px',
                    fontWeight: 700,
                    padding: '8px 16px',
                    borderRadius: '8px',
                    cursor: 'pointer'
                  }}
                >
                  Audit
                </button>
                <button style={styles.btnSecondary} onClick={() => window.print()}>Print</button>
              </div>
            </div>
          </div>
          {error && <div style={styles.errorBanner}><span>{error}</span><button style={styles.retryBtn} onClick={loadData}>Retry</button></div>}
          {loading ? (
            <div style={styles.card}><p style={{ ...styles.body, textAlign: 'center', padding: '2rem' }}>Loading results…</p></div>
          ) : (
            <>
              <div style={styles.summaryGrid}>
                <div style={styles.summaryCard}>
                  <span style={styles.summaryLabel}>Avg Sessions / Week</span>
                  <span style={styles.summaryValue}>{summary?.avgPerWeek != null ? summary.avgPerWeek.toFixed(1) : '—'}</span>
                  <span style={styles.summarySub}>across {summary.weeksCovered} weeks</span>
                </div>
                <div style={styles.summaryCard}>
                  <span style={styles.summaryLabel}>Total Volume Lifted</span>
                  <span style={styles.summaryValue}>{fmt(summary.totalVolume)} kg</span>
                  <span style={styles.summarySub}>{summary.sessions} total sessions</span>
                </div>
                <div style={styles.summaryCard}>
                  <span style={styles.summaryLabel}>Volume at ≥85%</span>
                  <span style={styles.summaryValue}>{summary?.pctAt85Plus != null ? summary.pctAt85Plus.toFixed(0) : '—'}%</span>
                  <span style={styles.summarySub}>{fmt(summary.volAt85Plus)} kg heavy work</span>
                </div>
                <div style={styles.summaryCard}>
                  <span style={styles.summaryLabel}>CORE Lifts Tracked</span>
                  <span style={styles.summaryValue}>{CORE_KEYS.some(() => summary.zoneVolumes.some(v => v > 0)) ? '✓ Active' : '— No data'}</span>
                  <span style={styles.summarySub}>6 CORE lifts monitored</span>
                </div>
              </div>

              <div style={styles.card}>
                <h2 style={styles.h2}>Volume at Intensity Distribution</h2>
                <div style={styles.barChartContainer}>
                  {summary.zoneVolumes.map((vol, i) => {
                    const maxVol = Math.max(...summary.zoneVolumes, 1);
                    const heightPct = (vol / maxVol) * 100;
                    const pctOfTotal = summary.totalVolume > 0 ? (vol / summary.totalVolume) * 100 : 0;
                    return (
                      <div key={i} style={styles.barCol}>
                        <div style={styles.barValueLabel}>{pctOfTotal != null ? pctOfTotal.toFixed(0) : '0'}%</div>
                        <div style={styles.barTrack}><div style={{ ...styles.barFill, height: `${heightPct}%`, backgroundColor: ZONE_COLORS[i] }}/></div>
                        <div style={styles.barLabel}>{ZONE_LABELS[i]}</div>
                        <div style={styles.barSubLabel}>{fmt(vol)} kg</div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div style={styles.card}>
                <h2 style={styles.h2}>Training Frequency</h2>
                {weeklyFrequency.length === 0 ? <p style={{ ...styles.body, textAlign: 'center', padding: '1rem' }}>No session data for this period.</p> : (
                  <div style={styles.freqChart}>
                    {weeklyFrequency.map((w, i) => (
                      <div key={i} style={styles.freqCol}>
                        <div style={styles.freqBarWrapper}><div style={{ ...styles.freqBar, height: `${(w.sessionCount / maxFreq) * 100}%` }}><span style={styles.freqCount}>{w.sessionCount}</span></div></div>
                        <div style={styles.freqLabel}>{new Date(w.week).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div style={styles.card}>
                <h2 style={styles.h2}>CORE Lift Progression Over Time</h2>
                {progressionData.length < 2 ? <p style={{ ...styles.body, textAlign: 'center', padding: '1rem' }}>Not enough data to plot progression yet — need at least 2 weeks of CORE lift sessions.</p> : <ProgressionChart data={progressionData} weeklyData={weeklyFrequency} />}
              </div>

              {selectedAthlete === 'all' && comparisonMatrix.length > 0 && (
                <div style={styles.card}>
                  <h2 style={styles.h2}>Athlete Comparison Matrix</h2>
                  <div style={styles.tableWrapper}>
                    <table style={styles.table}>
                      <thead>
                        <tr><th style={styles.th}>Athlete</th><th style={styles.th}>Sessions</th><th style={styles.th}>Avg / Wk</th><th style={styles.th}>Total Vol</th><th style={styles.th}>Vol ≥85%</th><th style={styles.th}>Heavy Focus</th></tr>
                      </thead>
                      <tbody>
                        {comparisonMatrix.sort((a, b) => b.pctAt85 - a.pctAt85).map((a, i) => (
                          <tr key={i} style={styles.tr}>
                            <td style={styles.td}><span title={a.name} style={styles.athleteNameCell}>{a.name}</span></td><td style={styles.td}>{a.sessions}</td><td style={styles.td}>{a.avgPerWeek != null ? a.avgPerWeek.toFixed(1) : '—'}</td><td style={styles.td}>{fmt(a.totalVol)} kg</td><td style={styles.td}>{a.pctAt85 != null ? a.pctAt85.toFixed(0) : '—'}%</td>
                            <td style={styles.td}><div style={styles.miniBarTrack}><div style={{ ...styles.miniBarFill, width: `${Math.min(a.pctAt85, 100)}%`, backgroundColor: a.pctAt85 >= 30 ? COLORS.zone4 : COLORS.zone2 }} /></div></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div style={styles.card}>
                <h2 style={styles.h2}>Current CORE Lift Maxes</h2>
                {filteredMaxes.length === 0 ? <p style={{ ...styles.body, textAlign: 'center', padding: '1.5rem' }}>No max data available.</p> : (
                  <div style={styles.tableWrapper}>
                    <table style={styles.table}>
                      <thead>
                        <tr><th style={styles.th}>Athlete</th><th style={styles.th}>Back Squat</th><th style={styles.th}>Deadlift</th><th style={styles.th}>Bench</th><th style={styles.th}>OHP</th><th style={styles.th}>Row</th><th style={styles.th}>Lat Pulldown</th></tr>
                      </thead>
                      <tbody>
                        {filteredMaxes.map((a, i) => (
                          <tr key={i} style={styles.tr}>
                            <td style={styles.td}><span title={a.name} style={styles.athleteNameCell}>{a.name}</span></td>
                            <td style={styles.td}>{a['Back Squat With Barbell - (CORE)'] ? `${a['Back Squat With Barbell - (CORE)']} kg` : '—'}</td>
                            <td style={styles.td}>{a['Deadlift With Barbell.v (CORE)'] ? `${a['Deadlift With Barbell.v (CORE)']} kg` : '—'}</td>
                            <td style={styles.td}>{a['Bench Press With Barbell - (CORE)'] ? `${a['Bench Press With Barbell - (CORE)']} kg` : '—'}</td>
                            <td style={styles.td}>{a['Shoulder Press Seated With Barbell - (CORE)'] ? `${a['Shoulder Press Seated With Barbell - (CORE)']} kg` : '—'}</td>
                            <td style={styles.td}>{a['Barbell Row On Bench - Back.v (CORE)'] ? `${a['Barbell Row On Bench - Back.v (CORE)']} kg` : '—'}</td>
                            <td style={styles.td}>{a['Lat Pulldown On Machine - Back (CORE)'] ? `${a['Lat Pulldown On Machine - Back (CORE)']} kg` : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div style={styles.card}>
                <div style={styles.collapsibleHeader} onClick={() => setShowLogbook(!showLogbook)}>
                  <h2 style={{ ...styles.h2, margin: 0 }}>Logbook Detail</h2>
                  <span style={styles.chevron}>{showLogbook ? '▼' : '▶'}</span>
                </div>
                {showLogbook && (
                  <div style={{ marginTop: '1rem' }}>
                    {filteredLogbook.length === 0 ? <p style={{ ...styles.body, textAlign: 'center', padding: '1.5rem' }}>No logbook entries.</p> : (
                      <div style={styles.tableWrapper}>
                        <table style={styles.table}>
                          <thead><tr>{['Date', 'Athlete', 'Exercise', 'Sets', 'Reps', '% Int.', 'Weight', 'Tempo', 'Rest', 'Set Vol'].map((h) => <th key={h} style={styles.th}>{h}</th>)}</tr></thead>
                          <tbody>
                            {filteredLogbook.map((entry, i) => (
                              <tr key={i} style={styles.tr}>
                                <td style={styles.td}>{entry.date ? new Date(entry.date).toLocaleDateString() : '—'}</td><td style={styles.td}><span title={entry.name} style={styles.athleteNameCell}>{entry.name || '—'}</span></td><td style={styles.td}>{entry.exercise || '—'}</td><td style={styles.td}>{entry.sets || '—'}</td><td style={styles.td}>{entry.reps || '—'}</td><td style={styles.td}>{entry.percentIntensity || entry.intensity || '—'}</td><td style={styles.td}>{entry.weight ? `${entry.weight} kg` : '—'}</td><td style={styles.td}>{entry.tempo || '—'}</td><td style={styles.td}>{entry.rest || '—'}</td><td style={styles.td}>{fmt(calcSetVolume(entry, maxesByAthlete))} kg</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {mainTab === 'wellness' && (
        <div>
          <div className="cr-toggle-bg">
            <button className={`cr-toggle-btn ${wellnessViewMode === 'grid' ? 'active' : ''}`} onClick={() => setWellnessViewMode('grid')}><LayoutGrid size={16} /> Readiness Grid</button>
            <button className={`cr-toggle-btn ${wellnessViewMode === 'charts' ? 'active' : ''}`} onClick={() => setWellnessViewMode('charts')}><BarChart2 size={16} /> Analytics</button>
          </div>
          
          {wellnessViewMode === 'grid' && (
            <div className="cr-search-box">
              <Search size={18} color="#94a3b8" />
              <input type="text" placeholder="Search roster..." value={wellnessSearch} onChange={(e) => setWellnessSearch(e.target.value)} />
            </div>
          )}

          {wellnessLoading ? (
            <div style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>Loading Roster Data...</div>
          ) : wellnessViewMode === 'grid' ? (
            <div className="cr-grid-card">
              <table className="cr-table">
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left' }}>Athlete</th>
                    <th><div style={{display:'flex', alignItems:'center', justifyContent:'center', gap:6}}><HandMetal size={14}/> Dyno (kg)</div></th>
                    <th><div style={{display:'flex', alignItems:'center', justifyContent:'center', gap:6}}><Smile size={14}/> Feeling</div></th>
                    <th><div style={{display:'flex', alignItems:'center', justifyContent:'center', gap:6}}><Heart size={14}/> Soreness</div></th>
                    <th><div style={{display:'flex', alignItems:'center', justifyContent:'center', gap:6}}><Moon size={14}/> Sleep</div></th>
                    <th><div style={{display:'flex', alignItems:'center', justifyContent:'center', gap:6}}><Utensils size={14}/> Nutrition</div></th>
                    {hasCycleData && <th><div style={{display:'flex', alignItems:'center', justifyContent:'center', gap:6}}><Droplet size={14}/> Cycle</div></th>}
                  </tr>
                </thead>
                <tbody>
                  {filteredWellnessRoster.map(athlete => {
                    const isAlert = athlete.status === 'fatigued';
                    let medBadge = null;
                    if (athlete.medicalStatus === 'Cannot Train' || athlete.medicalStatus === 'Cannot Train (Full Rehab)') {
                      medBadge = <span style={{ fontSize:'10px', background:'#fef2f2', color:'#dc2626', padding:'2px 6px', borderRadius:'4px', border:'1px solid #fca5a5', marginLeft:'8px', display:'flex', alignItems:'center', gap:'4px' }}><ShieldAlert size={10}/> OUT</span>;
                    } else if (athlete.medicalStatus === 'Modified Training') {
                      medBadge = <span style={{ fontSize:'10px', background:'#fffbeb', color:'#d97706', padding:'2px 6px', borderRadius:'4px', border:'1px solid #fcd34d', marginLeft:'8px' }}>MODIFIED</span>;
                    }

                    return (
                      <tr key={athlete.id} className={isAlert ? 'cr-alert-row' : ''}>
                        <td>
                          <div className="cr-athlete-name" onClick={() => openMedicalModal(athlete)}>
                            <div className="cr-avatar">{athlete.name.charAt(0)}</div>
                            <span title={athlete.name} style={{ maxWidth: '17ch', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{athlete.name}</span>
                            {medBadge}
                            {athlete.cycle && athlete.cycle.isLowHormone && (
                              <span title="Menstrual phase — estrogen and progesterone at their lowest. Individual variability is high: her wellness scores and how she reports feeling are the primary signal. Iron status is worth monitoring." style={{ fontSize:'10px', background:'#fef3c7', color:'#d97706', padding:'2px 6px', borderRadius:'4px', border:'1px solid #fcd34d', marginLeft:'8px', display:'inline-flex', alignItems:'center', gap:'4px', whiteSpace:'nowrap' }}>
                                <TrendingDown size={10}/> LOW-H
                              </span>
                            )}
                            {athlete.cycle && !athlete.cycle.trackingPaused && (athlete.cycle.missedFlagged || athlete.cycle.noCycle) && (
                              <span title="No recent period logged — in training athletes this can signal over-training or low energy availability. Worth a supportive check-in." style={{ fontSize:'10px', background:'#fffbeb', color:'#b45309', padding:'2px 6px', borderRadius:'4px', border:'1px solid #fcd34d', marginLeft:'8px', display:'inline-flex', alignItems:'center', gap:'4px', whiteSpace:'nowrap' }}>
                                <ShieldAlert size={10}/> CHECK IN
                              </span>
                            )}
                            {isAlert && !medBadge && <AlertCircle size={16} color="#dc2626" title="Fatigue Warning" style={{marginLeft:'8px'}} />}
                          </div>
                        </td>
                        <td><span title={athlete.grip != null && athlete.gripMax > 0 ? `${athlete.grip.toFixed(1)} kg — ${Math.round((athlete.grip / athlete.gripMax) * 100)}% of best ${athlete.gripMax.toFixed(1)} kg` : athlete.grip != null ? `${athlete.grip.toFixed(1)} kg — no grip baseline yet` : 'No grip logged today'} className={`status-badge ${athlete.grip != null ? getColorClass(athlete.grip, 'grip', athlete) : ''}`}>{athlete.grip != null ? athlete.grip.toFixed(1) : '--'}</span></td>
                        <td><span className={`status-badge ${athlete.feeling != null ? getColorClass(athlete.feeling, 'feeling') : ''}`}>{athlete.feeling != null ? athlete.feeling + '/10' : '--'}</span></td>
                        <td><span className={`status-badge ${athlete.soreness != null ? getColorClass(athlete.soreness, 'soreness') : ''}`}>{athlete.soreness != null ? athlete.soreness + '/10' : '--'}</span></td>
                        <td><span className={`status-badge ${athlete.sleep != null ? getColorClass(athlete.sleep, 'sleep') : ''}`}>{athlete.sleep != null ? athlete.sleep.toFixed(1) + 'h' : '--'}</span></td>
                        <td><span className={`status-badge ${athlete.nutrition != null ? getColorClass(athlete.nutrition, 'nutrition') : ''}`}>{athlete.nutrition != null ? athlete.nutrition + '/10' : '--'}</span></td>
                        {hasCycleData && (
                          <td>
                            {athlete.cycle
                              ? <CycleCell athlete={athlete} onOpen={() => setCycleModalAthlete(athlete)} />
                              : <span style={{ color: '#cbd5e1' }}>–</span>}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                  {filteredWellnessRoster.length === 0 && <tr><td colSpan={hasCycleData ? 7 : 6} style={{ padding: '32px', color: '#64748b' }}>No athletes found in active roster.</td></tr>}
                </tbody>
              </table>
            </div>
          ) : (
            <div>
              <div className="cr-metrics">
                <button className={`cr-metric-card ${activeWellnessMetric === 'grip' ? 'active-grip' : ''}`} onClick={() => setActiveWellnessMetric('grip')}><div className="cr-metric-label"><HandMetal size={16} color={activeWellnessMetric === 'grip' ? '#3b82f6' : 'currentColor'} /> Grip</div><div className="cr-metric-value">{avgGrip}<span className="cr-metric-unit">kg</span></div></button>
                <button className={`cr-metric-card ${activeWellnessMetric === 'feeling' ? 'active-feeling' : ''}`} onClick={() => setActiveWellnessMetric('feeling')}><div className="cr-metric-label"><Smile size={16} color={activeWellnessMetric === 'feeling' ? '#0ea5e9' : 'currentColor'} /> Feeling</div><div className="cr-metric-value">{avgFeeling}<span className="cr-metric-unit">/10</span></div></button>
                <button className={`cr-metric-card ${activeWellnessMetric === 'soreness' ? 'active-soreness' : ''}`} onClick={() => setActiveWellnessMetric('soreness')}><div className="cr-metric-label"><Heart size={16} color={activeWellnessMetric === 'soreness' ? '#ef4444' : 'currentColor'} /> Soreness</div><div className="cr-metric-value">{avgSoreness}<span className="cr-metric-unit">/10</span></div></button>
                <button className={`cr-metric-card ${activeWellnessMetric === 'sleep' ? 'active-sleep' : ''}`} onClick={() => setActiveWellnessMetric('sleep')}><div className="cr-metric-label"><Moon size={16} color={activeWellnessMetric === 'sleep' ? '#6366f1' : 'currentColor'} /> Sleep</div><div className="cr-metric-value">{avgSleep}<span className="cr-metric-unit">hrs</span></div></button>
                <button className={`cr-metric-card ${activeWellnessMetric === 'nutrition' ? 'active-nutrition' : ''}`} onClick={() => setActiveWellnessMetric('nutrition')}><div className="cr-metric-label"><Utensils size={16} color={activeWellnessMetric === 'nutrition' ? '#10b981' : 'currentColor'} /> Nutrition</div><div className="cr-metric-value">{avgNutrition}<span className="cr-metric-unit">/10</span></div></button>
              </div>

              <div className="cr-chart-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px', flexWrap: 'wrap', gap: '8px' }}>
                  <h3 style={{ fontSize: '18px', fontWeight: '700', color: '#0f172a', margin: 0 }}>{wellnessTimeRange === 'week' ? '7-Day Trend' : wellnessTimeRange === 'month' ? '30-Day Trend' : 'Season Trend'}</h3>
                  <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                    {['week', 'month', 'season'].map(range => (
                      <button key={range} onClick={() => setWellnessTimeRange(range)} style={{ padding: '4px 10px', borderRadius: '6px', border: wellnessTimeRange === range ? 'none' : '1px solid #e2e8f0', background: wellnessTimeRange === range ? '#008ed3' : '#fff', color: wellnessTimeRange === range ? '#fff' : '#008ed3', fontWeight: 700, fontSize: '11px', cursor: 'pointer' }}>{range === 'season' ? 'Season' : range.charAt(0).toUpperCase() + range.slice(1)}</button>
                    ))}
                    <select value={selectedChartUser} onChange={(e) => setSelectedChartUser(e.target.value)} className="cr-select" style={{ marginLeft: '8px', padding: '6px 12px', fontSize: '12px' }}>
                      <option value="team">Team Average</option>
                      <optgroup label="Active Roster">{wellnessRoster.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
                    </select>
                  </div>
                </div>
                
                <div style={{ height: '300px', width: '100%' }}>
                  {wellnessChartData.length === 0 ? <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', color: '#94a3b8' }}>No logs recorded yet.</div> : (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={wellnessChartData} margin={{ top: 5, right: 20, bottom: 5, left: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fontSize: 12, fill: '#64748b' }} dy={10} />
                        <YAxis domain={['dataMin - 1', 'dataMax + 1']} axisLine={false} tickLine={false} tick={{ fontSize: 12, fill: '#64748b' }} />
                        <Tooltip contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 12px rgba(0,0,0,0.1)' }} itemStyle={{ fontWeight: 'bold' }} formatter={(value) => [value.toFixed(1), '']} />
                        {activeWellnessMetric === 'grip' && <Line type="monotone" dataKey="grip" stroke="#3b82f6" strokeWidth={3} dot={{ r: 4, strokeWidth: 2 }} activeDot={{ r: 6 }} />}
                        {activeWellnessMetric === 'feeling' && <Line type="monotone" dataKey="feeling" stroke="#0ea5e9" strokeWidth={3} dot={{ r: 4, strokeWidth: 2 }} activeDot={{ r: 6 }} />}
                        {activeWellnessMetric === 'soreness' && <Line type="monotone" dataKey="soreness" stroke="#ef4444" strokeWidth={3} dot={{ r: 4, strokeWidth: 2 }} activeDot={{ r: 6 }} />}
                        {activeWellnessMetric === 'sleep' && <Line type="monotone" dataKey="sleep" stroke="#6366f1" strokeWidth={3} dot={{ r: 4, strokeWidth: 2 }} activeDot={{ r: 6 }} />}
                        {activeWellnessMetric === 'nutrition' && <Line type="monotone" dataKey="nutrition" stroke="#10b981" strokeWidth={3} dot={{ r: 4, strokeWidth: 2 }} activeDot={{ r: 6 }} />}
                      </LineChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* MEDICAL CLINICAL FILE MODAL */}
      {medicalModalOpen && selectedMedicalAthlete && (
        <div className="modal-overlay" onClick={() => !medSaving && setMedicalModalOpen(false)}>
          <div className="modal-content" onClick={e=>e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', paddingBottom: '16px', borderBottom: '1px solid #e2e8f0' }}>
              <h2 style={{ margin: 0, fontSize: '20px', color: '#0f172a' }}>{selectedMedicalAthlete.name} - Clinical File</h2>
              <button onClick={() => setMedicalModalOpen(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b' }}><X size={24}/></button>
            </div>

            <div style={{ maxHeight: '40vh', overflowY: 'auto', marginBottom: '20px' }}>
              {selectedMedicalAthlete.medicalHistory.length === 0 ? <p style={{ color: '#64748b' }}>No medical history.</p> : 
                selectedMedicalAthlete.medicalHistory.map((m, i) => (
                  <div key={i} style={{ padding: '12px', border: '1px solid #e2e8f0', borderRadius: '8px', marginBottom: '8px', background: '#f8fafc' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                      <strong style={{ color: '#0f172a' }}>{m.bodyPart}</strong>
                      <span style={{ fontSize: '12px', color: '#64748b' }}>{m.dateStr}</span>
                    </div>
                    <div style={{ fontSize: '12px', marginBottom: '8px' }}>
                      <span style={{ background: '#fef2f2', color: '#dc2626', padding: '2px 6px', borderRadius: '4px', marginRight: '6px' }}>Pain: {m.pain}</span>
                      <span style={{ background: '#e0f2fe', color: '#0284c7', padding: '2px 6px', borderRadius: '4px' }}>{m.status}</span>
                    </div>
                    {m.notes && <p style={{ fontSize: '13px', color: '#475569', margin: 0 }}>"{m.notes}"</p>}
                    {m.loggedBy && <p style={{ fontSize: '12px', color: '#64748b', margin: '6px 0 0 0' }}>Logged by: {m.loggedBy}</p>}
                  </div>
                ))
              }
            </div>

            <div style={{ background: '#f1f5f9', padding: '16px', borderRadius: '8px' }}>
              <h4 style={{ margin: '0 0 12px 0', fontSize: '14px' }}>Update Treatment / Clearance</h4>
              <label style={{ fontSize: '12px', fontWeight: '700', color: '#64748b', display: 'block', marginBottom: '4px' }}>Status</label>
              <select value={medFormStatus} onChange={e=>setMedFormStatus(e.target.value)} style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid #cbd5e1', marginBottom: '12px' }}>
                <option value="Cannot Train (Full Rehab)">Cannot Train (Full Rehab)</option>
                <option value="Modified Training">Modified Training</option>
                <option value="Fully Fit (Cleared)">Fully Fit (Cleared)</option>
              </select>
              <label style={{ fontSize: '12px', fontWeight: '700', color: '#64748b', display: 'block', marginBottom: '4px' }}>Clinical Notes</label>
              <textarea value={medFormNotes} onChange={e=>setMedFormNotes(e.target.value)} placeholder="e.g. Swelling reduced. Cleared for bike." style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid #cbd5e1', marginBottom: '16px', minHeight: '60px', resize: 'vertical' }} />
              <button onClick={handleSaveMedical} disabled={medSaving} style={{ width: '100%', padding: '12px', background: '#008ed3', color: 'white', border: 'none', borderRadius: '8px', fontWeight: '700', cursor: 'pointer' }}>
                {medSaving ? 'Saving...' : 'Save Clinical Update'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CYCLE INSIGHTS MODAL (v1.6.0) — opened from the Readiness Grid cycle pill */}
      {cycleModalAthlete && cycleModalAthlete.cycle && (
        <CycleInsightsModal athlete={cycleModalAthlete} onClose={() => setCycleModalAthlete(null)} />
      )}

      {showMaxModal && (
        <div className="modal-overlay" onClick={() => { if (!maxSaving) setShowMaxModal(false); }}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <h2 style={{ fontSize: '20px', fontWeight: '800', color: COLORS.darkText, margin: '0 0 4px 0' }}>Set 1RM</h2>
            <p style={{ fontSize: '13px', color: COLORS.bodyGray, margin: '0 0 16px 0' }}>
              Athlete: <strong>{selectedAthlete}</strong> — the saved 1RM feeds the Epley formula used to calculate loads in the Program Viewer.
            </p>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: '700', color: COLORS.bodyGray, textTransform: 'uppercase', marginBottom: '6px' }}>
              Exercise (1RM / Epley enabled)
            </label>
            <div style={{ position: 'relative' }}>
              <input
                type="text"
                value={maxSearchQuery}
                onChange={(e) => { setMaxSearchQuery(e.target.value); setMaxExerciseSel(''); setShowMaxDropdown(true); }}
                onFocus={() => setShowMaxDropdown(true)}
                onBlur={() => setShowMaxDropdown(false)}
                autoComplete="off"
                placeholder="Type to search exercises..."
                style={{ ...styles.input, width: '100%', cursor: 'text' }}
              />
              {showMaxDropdown && (
                <ul style={{ position: 'absolute', top: '100%', left: 0, right: 0, margin: '4px 0 0 0', padding: '4px 0', listStyle: 'none', background: COLORS.white, border: `1px solid ${COLORS.border}`, borderRadius: '8px', boxShadow: '0 8px 20px rgba(0,0,0,0.12)', maxHeight: '220px', overflowY: 'auto', zIndex: 10 }}>
                  {filteredMaxExercises.length === 0 ? (
                    <li style={{ padding: '10px 12px', color: COLORS.bodyGray, fontSize: '14px' }}>No exercises found.</li>
                  ) : (
                    filteredMaxExercises.map((ex) => (
                      <li
                        key={ex.name}
                        onMouseDown={(e) => { e.preventDefault(); setMaxExerciseSel(ex.name); setMaxSearchQuery(ex.name); setShowMaxDropdown(false); }}
                        style={{ padding: '10px 12px', fontSize: '14px', color: COLORS.darkText, cursor: 'pointer' }}
                      >
                        {ex.name}
                      </li>
                    ))
                  )}
                </ul>
              )}
            </div>
            {maxExerciseSel && currentMaxes[maxExerciseSel] ? (
              <p style={{ fontSize: '12px', color: COLORS.green, margin: '8px 0 0 0', fontWeight: '600' }}>
                Current saved 1RM: {currentMaxes[maxExerciseSel]} kg
              </p>
            ) : null}
            <div style={{ display: 'flex', gap: '12px', marginTop: '14px' }}>
              <div style={{ flex: 1 }}>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: '700', color: COLORS.bodyGray, textTransform: 'uppercase', marginBottom: '6px' }}>1RM (kg)</label>
                <input type="number" min="0" step="0.5" value={maxValueInput} onChange={(e) => setMaxValueInput(e.target.value)} placeholder="e.g. 120" style={{ ...styles.input, width: '100%', cursor: 'text' }} />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: '700', color: COLORS.bodyGray, textTransform: 'uppercase', marginBottom: '6px' }}>Date</label>
                <input type="date" value={maxDateInput} onChange={(e) => setMaxDateInput(e.target.value)} style={{ ...styles.input, width: '100%' }} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: '10px', marginTop: '20px' }}>
              <button onClick={handleSaveMax} disabled={maxSaving} style={{ flex: 1, background: COLORS.primaryBlue, color: COLORS.white, border: 'none', borderRadius: '8px', padding: '12px', fontWeight: '700', fontSize: '14px', cursor: maxSaving ? 'wait' : 'pointer', opacity: maxSaving ? 0.7 : 1 }}>
                {maxSaving ? 'Saving…' : 'Save 1RM'}
              </button>
              <button onClick={() => setShowMaxModal(false)} disabled={maxSaving} style={{ flex: 1, background: COLORS.white, color: COLORS.bodyGray, border: `1px solid ${COLORS.border}`, borderRadius: '8px', padding: '12px', fontWeight: '700', fontSize: '14px', cursor: 'pointer' }}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      <HelpButton pageName="Coach Results" position="bottom-right" />
    </div>
  );
}

const ProgressionChart = memo(function ProgressionChart({ data, weeklyData }) {
  const width = 720; const height = 280; const padding = { top: 20, right: 20, bottom: 40, left: 50 };
  const chartW = width - padding.left - padding.right; const chartH = height - padding.top - padding.bottom;
  const weeks = data.map((d) => d.week);
  const allValues = data.flatMap((d) => [d.backSquat, d.deadlift, d.benchPress].filter(Boolean));
  if (allValues.length === 0) return <p style={{ color: COLORS.bodyGray }}>No progression data.</p>;

  const minY = Math.min(...allValues) * 0.9; const maxY = Math.max(...allValues) * 1.05;
  const xScale = (i) => padding.left + (i / Math.max(weeks.length - 1, 1)) * chartW;
  const yScale = (val) => padding.top + chartH - ((val - minY) / (maxY - minY)) * chartH;
  const lifts = [ { key: 'backSquat', label: 'Back Squat', color: COLORS.zone4 }, { key: 'benchPress', label: 'Bench', color: COLORS.zone3 }, { key: 'deadlift', label: 'Deadlift', color: COLORS.zone5 } ];
  const maxVol = Math.max(...weeklyData.map((w) => w.volume), 1);
  const volBarWidth = chartW / Math.max(weeklyData.length, 1) * 0.6;

  return (
    <div style={{ overflowX: 'auto' }}>
      <svg width={width} height={height} style={{ display: 'block' }}>
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padding.top + chartH * t; const val = maxY - (maxY - minY) * t;
          return <g key={t}><line x1={padding.left} y1={y} x2={width - padding.right} y2={y} stroke={COLORS.border} strokeWidth="1" /><text x={padding.left - 8} y={y + 4} textAnchor="end" fontSize="11" fill={COLORS.bodyGray}>{Math.round(val)}</text></g>;
        })}
        {weeklyData.map((w, i) => {
          const x = xScale(i) - volBarWidth / 2; const barH = (w.volume / maxVol) * chartH * 0.4;
          return <rect key={`vol-${i}`} x={x} y={padding.top + chartH - barH} width={volBarWidth} height={barH} fill={COLORS.zone1} opacity="0.5" rx="2" />;
        })}
        {lifts.map((lift) => {
          const points = data.map((d, i) => (d[lift.key] ? `${xScale(i)},${yScale(d[lift.key])}` : null)).filter(Boolean);
          if (points.length < 2) return null;
          return (
            <g key={lift.key}>
              <polyline points={points.join(' ')} fill="none" stroke={lift.color} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
              {points.map((p, i) => { const [px, py] = p.split(',').map(Number); return <circle key={i} cx={px} cy={py} r="3.5" fill={lift.color} />; })}
            </g>
          );
        })}
        {weeks.map((wk, i) => <text key={wk} x={xScale(i)} y={height - padding.bottom + 18} textAnchor="middle" fontSize="10" fill={COLORS.bodyGray}>{new Date(wk).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</text>)}
        {lifts.map((lift, i) => (
          <g key={`legend-${lift.key}`}>
            <line x1={padding.left + i * 120} y1={8} x2={padding.left + i * 120 + 16} y2={8} stroke={lift.color} strokeWidth="2.5" />
            <text x={padding.left + i * 120 + 22} y={12} fontSize="11" fill={COLORS.darkText}>{lift.label}</text>
          </g>
        ))}
        <rect x={padding.left + 360} y={3} width={12} height={10} fill={COLORS.zone1} opacity="0.5" rx="2" />
        <text x={padding.left + 378} y={12} fontSize="11" fill={COLORS.darkText}>Weekly Volume</text>
      </svg>
    </div>
  );
});

// =====================================================================
// CYCLE TRACKING (v1.6.0) — Readiness Grid cell + Cycle Insights modal.
// Rendered only for athletes who opted in to cycle tracking. Coach sees
// phase-level context and forward outlook — never raw logged dates.
// =====================================================================
// v1.12.0: band colors are the program-wide phase shades (see PHASE_BAND_COLORS)
const CYCLE_BAND_COLORS = PHASE_BAND_COLORS;

const CycleSparkline = memo(function CycleSparkline({ ctx }) {
  const lastDay = Math.max(28, ctx.cycleDay);
  const data = [];
  for (let d = 1; d <= lastDay; d++) {
    const v = compositeLevel(d, ctx.cycleLength);
    data.push({ day: d, v, mark: d === ctx.cycleDay ? v : null });
  }
  const status = PHASE_STATUS[ctx.status] || {};
  const color = status.color || '#8b5cf6';
  return (
    <div style={{ width: 96, height: 38 }} title="Composite hormone curve (population average) — dot marks today">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 4, right: 2, bottom: 0, left: 2 }}>
          <XAxis dataKey="day" hide />
          <YAxis domain={[0, 100]} hide />
          <Area type="monotone" dataKey="v" stroke={color} fill={color} fillOpacity={0.15} strokeWidth={1.5} isAnimationActive={false} />
          <Line type="monotone" dataKey="mark" stroke="transparent" strokeWidth={0} dot={{ r: 3, fill: '#0f172a', stroke: '#ffffff', strokeWidth: 1 }} connectNulls={false} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
});

const CycleCell = memo(function CycleCell({ athlete, onOpen }) {
  const ctx = athlete.cycle;
  // v1.12.0: tracking paused (not tracking, or on a hormonal contraceptive —
  // the app never assumes which) — phase guidance and the sparkline are
  // hidden behind a neutral state.
  if (ctx.trackingPaused) {
    return (
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        <button
          onClick={onOpen}
          title="Cycle tracking is paused for this athlete — phase guidance is hidden. Tap for details."
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: '1px solid #e2e8f0', background: '#f1f5f9', color: '#64748b', padding: '4px 10px', borderRadius: 999, fontWeight: 700, fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap' }}
        >
          PAUSED
        </button>
      </div>
    );
  }
  const status = PHASE_STATUS[ctx.status] || {};
  const ArrowIcon = status.arrow === 'down' ? TrendingDown : status.arrow === 'up' ? TrendingUp : MoveHorizontal;
  const welfare = ctx.missedFlagged || ctx.noCycle;
  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <button
        onClick={onOpen}
        title={welfare
          ? 'No recent cycle logged — tap for details'
          : `${status.label} — tap for cycle insights`}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: `1px solid ${welfare ? '#fcd34d' : (status.border || '#e2e8f0')}`, background: welfare ? '#fffbeb' : (status.bg || '#f8fafc'), color: welfare ? '#b45309' : (status.color || '#64748b'), padding: '4px 10px', borderRadius: 999, fontWeight: 700, fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap' }}
      >
        {welfare ? <><ShieldAlert size={11} /> CHECK IN</> : <>D{ctx.cycleDay} <ArrowIcon size={12} /></>}
      </button>
      <CycleSparkline ctx={ctx} />
    </div>
  );
});

const CycleInsightsModal = memo(function CycleInsightsModal({ athlete, onClose }) {
  const ctx = athlete.cycle;
  if (!ctx) return null;
  const status = PHASE_STATUS[ctx.status] || {};
  const data = buildCycleChartData(ctx, 4);
  const guidance = getTrainingGuidance(ctx);
  const forward = getForwardWindow(ctx, 7);

  // v1.12.0: tracking paused — nothing phase-based to show.
  if (ctx.trackingPaused) {
    return (
      <div className="modal-overlay" onClick={onClose}>
        <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', paddingBottom: '16px', borderBottom: '1px solid #e2e8f0' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: '20px', color: '#0f172a' }}>{athlete.name} — Cycle Insights</h2>
              <span style={{ fontSize: '12px', fontWeight: 700, color: '#64748b', background: '#f1f5f9', padding: '3px 10px', borderRadius: 999, display: 'inline-block', marginTop: 6 }}>
                Cycle tracking paused
              </span>
            </div>
            <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b' }}><X size={24}/></button>
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '12px 14px' }}>
            <AlertCircle size={15} color="#64748b" style={{ flexShrink: 0, marginTop: 1 }} />
            <p style={{ fontSize: 13, color: '#475569', margin: 0, lineHeight: 1.5 }}>
              Cycle tracking is off for this athlete, so phase guidance is hidden rather than shown. She may have paused it herself, or be using a hormonal contraceptive — the pill changes the hormone patterns behind the population-average curves. Her logged history is retained; she can re-enable tracking at any time from her Wellness page.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // Group consecutive days into phase bands for the background shading.
  const bands = [];
  let bandStart = null, bandPhase = null;
  data.forEach(row => {
    const ph = getPhase(row.day, ctx.cycleLength);
    if (ph !== bandPhase) {
      if (bandPhase) bands.push({ from: bandStart, to: row.day - 1, phase: bandPhase });
      bandPhase = ph; bandStart = row.day;
    }
  });
  if (bandPhase) bands.push({ from: bandStart, to: data[data.length - 1].day, phase: bandPhase });

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: 660 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', paddingBottom: '16px', borderBottom: '1px solid #e2e8f0' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '20px', color: '#0f172a' }}>{athlete.name} — Cycle Insights</h2>
            <span style={{ fontSize: '12px', fontWeight: 700, color: status.color, background: status.bg, padding: '3px 10px', borderRadius: 999, display: 'inline-block', marginTop: 6 }}>
              Day {ctx.cycleDay} of ~{Math.round(ctx.cycleLength)} · {status.label}
            </span>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b' }}><X size={24}/></button>
        </div>

        <div style={{ height: 260, width: '100%', marginBottom: 8 }}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 14, right: 10, bottom: 0, left: -20 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
              <XAxis dataKey="day" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#94a3b8' }} />
              <YAxis domain={[0, 110]} hide />
              <Tooltip
                labelFormatter={(d) => `Cycle day ${d}`}
                contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 12px rgba(0,0,0,0.1)' }}
                itemStyle={{ fontWeight: 'bold' }}
              />
              {bands.map((b, i) => (
                <ReferenceArea key={i} x1={b.from} x2={b.to} fill={CYCLE_BAND_COLORS[b.phase] || '#f8fafc'} fillOpacity={0.45} stroke="none" />
              ))}
              <ReferenceLine x={ctx.cycleDay} stroke="#0f172a" strokeDasharray="4 4" label={{ value: 'Today', position: 'top', fill: '#0f172a', fontSize: 11, fontWeight: 700 }} />
              <Line type="monotone" dataKey="estrogen" stroke="#ec4899" strokeWidth={2.5} dot={false} name="Estrogen" />
              <Line type="monotone" dataKey="progesterone" stroke="#8b5cf6" strokeWidth={2.5} dot={false} name="Progesterone" />
              <Line type="monotone" dataKey="testosterone" stroke="#f97316" strokeWidth={2} dot={false} name="Testosterone" />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <p style={{ fontSize: 11, color: '#94a3b8', margin: '0 0 16px 0', textAlign: 'center' }}>
          <span style={{ color: '#ec4899', fontWeight: 700 }}>Estrogen</span> · <span style={{ color: '#8b5cf6', fontWeight: 700 }}>Progesterone</span> · <span style={{ color: '#f97316', fontWeight: 700 }}>Testosterone</span> — bands: <span style={{ color: '#16a34a', fontWeight: 700 }}>green</span> = follicular/ovulatory · <span style={{ color: '#d97706', fontWeight: 700 }}>amber/yellow</span> = menstrual/luteal (informational only)
        </p>

        {/* 7-day forward outlook — "low today, peaking Wednesday" */}
        <p style={{ fontSize: 12, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.5, margin: '0 0 8px 0' }}>Next 7 Days</p>
        <div style={{ display: 'flex', gap: 6, marginBottom: 16 }}>
          {forward.map((f, i) => {
            const st = PHASE_STATUS[f.status] || {};
            const label = i === 0 ? 'Today' : i === 1 ? 'Tmrw' : new Date(f.dateYmd + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short' });
            return (
              <div key={i} style={{ flex: 1, textAlign: 'center', background: st.bg || '#f8fafc', border: `1px solid ${st.border || '#e2e8f0'}`, borderRadius: 8, padding: '8px 2px' }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>{label}</div>
                <div style={{ fontSize: 14, fontWeight: 800, color: st.color || '#64748b' }}>D{f.cycleDay}</div>
                <div style={{ fontSize: 9.5, color: '#64748b', whiteSpace: 'nowrap' }}>{f.phase === 'menstrual' ? 'Low' : f.phase === 'follicular' ? 'Rising' : f.phase === 'ovulatory' ? 'Peak' : f.phase === 'luteal' ? 'Luteal' : 'Falling'}</div>
              </div>
            );
          })}
        </div>

        {/* Training guidance */}
        {guidance && (
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '12px 14px', marginBottom: 12 }}>
            <p style={{ fontSize: 14, fontWeight: 800, color: '#0f172a', margin: '0 0 6px 0' }}>{guidance.headline}</p>
            <p style={{ fontSize: 13, color: '#475569', margin: 0, lineHeight: 1.5 }}>{guidance.detail}</p>
            {guidance.flags && guidance.flags.length > 0 && (
              <div style={{ marginTop: 10, borderTop: '1px dashed #e2e8f0', paddingTop: 10 }}>
                {guidance.flags.map((flag, i) => (
                  <p key={i} style={{ fontSize: 13, color: '#b45309', margin: i > 0 ? '6px 0 0 0' : 0, display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                    <ShieldAlert size={14} style={{ flexShrink: 0, marginTop: 2 }} /> {flag}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, background: '#f8fafc', borderRadius: 8, padding: '8px 10px' }}>
          <AlertCircle size={14} color="#94a3b8" style={{ flexShrink: 0, marginTop: 1 }} />
          <p style={{ fontSize: 12, color: '#94a3b8', margin: 0, lineHeight: 1.45 }}>
            Curves are population averages for orientation, not individual measurements or medical advice. Growth hormone isn&apos;t charted because it follows sleep and training, not cycle day. Dates stay private to the athlete — coaches see phase context only.
          </p>
        </div>
      </div>
    </div>
  );
});

const styles = {
  page: { padding: '4px', backgroundColor: COLORS.cardBg, minHeight: 'calc(100vh - 120px)' },
  titleWrapper: { textAlign: 'center', paddingTop: '4px', marginBottom: '1.5rem' },
  card: { backgroundColor: COLORS.white, borderRadius: '12px', padding: '1.25rem', marginBottom: '1rem', boxShadow: '0 1px 3px rgba(0,0,0,0.08)', border: `1px solid ${COLORS.border}` },
  h2: { fontSize: '18px', fontWeight: '700', color: COLORS.darkText, margin: '0 0 0.75rem 0' },
  body: { fontSize: '15px', color: COLORS.bodyGray },
  filterRow: { display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'flex-end' },
  filterGroup: { display: 'flex', flexDirection: 'column', gap: '4px' },
  filterActions: { display: 'flex', gap: '0.5rem', marginLeft: 'auto' },
  label: { fontSize: '13px', fontWeight: '600', color: COLORS.darkText },
  select: { padding: '8px 12px', borderRadius: '8px', border: `1px solid ${COLORS.border}`, fontSize: '15px', color: COLORS.darkText, backgroundColor: COLORS.white, cursor: 'pointer', minWidth: '160px' },
  input: { padding: '8px 12px', borderRadius: '8px', border: `1px solid ${COLORS.border}`, fontSize: '15px', color: COLORS.darkText, backgroundColor: COLORS.white, cursor: 'pointer' },
  btnSecondary: { padding: '8px 16px', borderRadius: '8px', border: `1px solid ${COLORS.primaryBlue}`, backgroundColor: COLORS.white, color: COLORS.primaryBlue, fontSize: '13px', fontWeight: '600', cursor: 'pointer' },
  summaryGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem', marginBottom: '1rem' },
  summaryCard: { backgroundColor: COLORS.white, borderRadius: '12px', padding: '1.25rem', border: `1px solid ${COLORS.border}`, boxShadow: '0 1px 3px rgba(0,0,0,0.08)', display: 'flex', flexDirection: 'column', gap: '4px' },
  summaryLabel: { fontSize: '13px', color: COLORS.bodyGray, fontWeight: '600' },
  summaryValue: { fontSize: '26px', fontWeight: '700', color: COLORS.primaryBlue },
  summarySub: { fontSize: '12px', color: COLORS.bodyGray },
  barChartContainer: { display: 'flex', alignItems: 'flex-end', gap: '0.75rem', height: '220px', paddingTop: '1.5rem' },
  barCol: { display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1, height: '100%' },
  barValueLabel: { fontSize: '13px', fontWeight: '700', color: COLORS.darkText, marginBottom: '4px' },
  barTrack: { flex: 1, width: '100%', maxWidth: '80px', display: 'flex', flexDirection: 'column-reverse' },
  barFill: { width: '100%', borderRadius: '6px 6px 0 0', minHeight: '4px', transition: 'height 0.3s ease' },
  barLabel: { fontSize: '13px', fontWeight: '600', color: COLORS.darkText, marginTop: '6px' },
  barSubLabel: { fontSize: '11px', color: COLORS.bodyGray },
  freqChart: { display: 'flex', alignItems: 'flex-end', gap: '0.5rem', height: '180px', overflowX: 'auto', paddingTop: '0.5rem' },
  freqCol: { display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: '48px', height: '100%' },
  freqBarWrapper: { flex: 1, width: '32px', display: 'flex', flexDirection: 'column-reverse' },
  freqBar: { width: '100%', backgroundColor: COLORS.primaryBlue, borderRadius: '6px 6px 0 0', minHeight: '8px', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: '4px' },
  freqCount: { fontSize: '11px', fontWeight: '700', color: COLORS.white },
  freqLabel: { fontSize: '10px', color: COLORS.bodyGray, marginTop: '4px', textAlign: 'center' },
  tableWrapper: { overflowX: 'auto' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '15px' },
  th: { textAlign: 'left', padding: '10px 12px', backgroundColor: COLORS.primaryBlue, color: COLORS.white, fontWeight: '600', fontSize: '13px', whiteSpace: 'nowrap' },
  tr: { borderBottom: `1px solid ${COLORS.border}` },
  td: { padding: '10px 12px', color: COLORS.darkText, fontSize: '14px', whiteSpace: 'nowrap' },
  athleteNameCell: { display: 'inline-block', verticalAlign: 'bottom', maxWidth: '20ch', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  miniBarTrack: { width: '80px', height: '10px', backgroundColor: COLORS.lightBg, borderRadius: '5px', overflow: 'hidden' },
  miniBarFill: { height: '100%', borderRadius: '5px', transition: 'width 0.3s ease' },
  collapsibleHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', userSelect: 'none' },
  chevron: { fontSize: '14px', color: COLORS.bodyGray },
  errorBanner: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '12px 16px', marginBottom: '1rem', color: COLORS.red, fontSize: '14px' },
  retryBtn: { padding: '4px 12px', borderRadius: '6px', border: `1px solid ${COLORS.red}`, backgroundColor: COLORS.white, color: COLORS.red, fontSize: '13px', cursor: 'pointer', fontWeight: '600' }
};
