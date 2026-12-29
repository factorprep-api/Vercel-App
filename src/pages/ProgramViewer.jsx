import { useState, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Play, Video, Image as ImageIcon, Save, CheckCircle, MessageSquare, UserPlus, Globe, Timer, Pause, Plus, Minus, X, ArrowLeft, ShieldAlert, ChevronDown, ChevronUp } from 'lucide-react';
import { getYouTubeId } from '../utils/helpers';
import { useAuth } from '../hooks/useAuth';
import { getAthleteByEmail, saveSession, getMediaType, getLatestMaxes, fetchLogbookByAthlete, fetchPrograms, fetchLibrary, fetchEntitledPods, fetchProgramGuidance } from '../api';
import HelpButton from '../components/HelpButton';
import './program-viewer.css';

function normalizeString(str) {
  return String(str).toLowerCase().replace(/\./g, ' ').replace(/[^\w\s]/g, '').replace(/\s+/g, ' ').trim();
}

function extractMediaUrl(rawVid) {
  if (!rawVid) return '';
  let match = String(rawVid).match(/https:\/\/[^"'\s<>]+/i);
  if (match) {
    let cleanUrl = match[0];
    if (cleanUrl.includes('b-cdn.net') && !cleanUrl.toLowerCase().match(/\.(mp4|png|jpe?g|gif|webp|mp3|wav|m4a|webm|mov)$/i)) cleanUrl += '.mp4';
    return cleanUrl;
  }
  if (String(rawVid).includes('youtube') || String(rawVid).includes('youtu.be')) return String(rawVid);
  match = String(rawVid).match(/http:\/\/[^"'\s<>]+/i);
  if (match) {
    let cleanUrl = match[0];
    if (cleanUrl.includes('b-cdn.net') && !cleanUrl.toLowerCase().match(/\.(mp4|png|jpe?g|gif|webp|mp3|wav|m4a|webm|mov)$/i)) cleanUrl += '.mp4';
    return cleanUrl;
  }
  if (String(rawVid).match(/^www\./) || String(rawVid).match(/\.com|\.net|\.be/)) {
    let url = 'https://' + String(rawVid).trim();
    if (url.includes('b-cdn.net') && !url.toLowerCase().match(/\.(mp4|png|jpe?g|gif|webp|mp3|wav|m4a|webm|mov)$/i)) url += '.mp4';
    return url;
  }
  return '';
}

// v1.13.0: guidance sheet renderer — text nodes only, never HTML. Section
// headers render only when the section has content (no empty red block).
function GuidanceSections({ g }) {
  if (!g) return null;
  const arr = (v) => (Array.isArray(v) ? v : []);
  return (
    <>
      {arr(g.red_flags).length > 0 && (
        <div className="pv-guidance-section pv-redflags">
          <h5><ShieldAlert size={13} /> Red flags — stop &amp; seek advice</h5>
          <ul>{arr(g.red_flags).map((f, i) => <li key={i}>{f}</li>)}</ul>
        </div>
      )}
      {arr(g.donts).length > 0 && (
        <div className="pv-guidance-section pv-donts">
          <h5>Don'ts / can't-do</h5>
          <ul>{arr(g.donts).map((f, i) => <li key={i}>{f}</li>)}</ul>
        </div>
      )}
      {arr(g.dos).length > 0 && (
        <div className="pv-guidance-section pv-dos">
          <h5>Do's</h5>
          <ul>{arr(g.dos).map((f, i) => <li key={i}>{f}</li>)}</ul>
        </div>
      )}
      {g.note && <p className="pv-guidance-note">{g.note}</p>}
    </>
  );
}

function parseTimeToSeconds(str) {
  if (!str) return 0;
  const colonMatch = str.match(/(\d+):(\d+)/);
  if (colonMatch) return parseInt(colonMatch[1]) * 60 + parseInt(colonMatch[2]);
  const secMatch = str.match(/(\d+(?:\.\d+)?)\s*s/i);
  if (secMatch) return parseFloat(secMatch[1]);
  const rawNum = parseFloat(str);
  if (!isNaN(rawNum)) return rawNum;
  return 0;
}

function formatSecondsToTime(sec) {
  if (sec < 60) return Math.round(sec * 10) / 10 + 's';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function parseDistance(str) {
  if (!str) return { val: 0, unit: 'm' };
  const match = str.match(/(\d+(?:\.\d+)?)\s*(m|km)/i);
  if (match) return { val: parseFloat(match[1]), unit: match[2].toLowerCase() };
  const rawNum = parseFloat(str);
  if (!isNaN(rawNum)) return { val: rawNum, unit: 'm' };
  return { val: 0, unit: 'm' };
}

// Recall rule: the athlete's most recent logged set for this exercise,
// but ONLY when it exactly matches the prescribed reps AND intensity.
// Returns the logged weight (kg) or 0 — NO formula is applied to history:
// the Epley formula is only valid from a true 1RM. There is deliberately
// no loose "latest weight" fallback: a weight proven at 3 reps @ 90% is
// not a safe suggestion for 8 reps @ 50%, so no exact match means no
// suggestion (the field stays empty).
function recallLogbookWeight(logbookByExercise, exerciseName, reps, intensity) {
  const entries = logbookByExercise[normalizeString(exerciseName)];
  if (!entries || entries.length === 0) return 0;
  const presReps = parseFloat(String(reps).replace('%', '')) || null;
  const presPct = parseFloat(String(intensity).replace('%', '')) || null;
  if (!presReps || !presPct) return 0;
  // Entries arrive newest-first (logbook fetch is ordered created_at desc),
  // so find() returns the MOST RECENT set matching the exact prescription.
  const match = entries.find(e => (parseFloat(e.wt) || 0) > 0
    && (parseFloat(e.reps) || 0) === presReps && (parseFloat(e.intensity) || 0) === presPct);
  return match ? parseFloat(match.wt) : 0;
}

function calculateTargetLoad(libraryData, athleteMaxes, lastWeights, exerciseName, reps, intensity, logbookByExercise = {}) {
  if (!intensity || isNaN(parseFloat(intensity)) || parseFloat(intensity) <= 0) return { text: '', val: '', source: 'none', metric: '' };
  const safeReps = parseFloat(reps) || 1;
  const intensityDecimal = parseFloat(intensity) / 100;
  const exInfo = libraryData.find(ex => normalizeString(ex[0]) === normalizeString(exerciseName));
  let calcType = String(exInfo?.[3] || '').trim().toLowerCase();
  if (calcType === 'yes') calcType = 'weight';
  let source = 'none';
  let targetText = '';
  let targetVal = '';
  let metricType = calcType;
  if (calcType === 'time') {
    const lastEntry = lastWeights[normalizeString(exerciseName)];
    if (lastEntry) {
      // Real stored seconds first (metric_time_s, v1.14.0). The legacy
      // reps-string parse only applies to rows logged before the column
      // existed - it parsed the integer REPS COUNT as seconds, producing
      // garbage targets for time exercises.
      let prevSeconds = lastEntry.timeS != null ? Number(lastEntry.timeS) : parseTimeToSeconds(lastEntry.repsString);
      if (prevSeconds > 0) {
        const targetSeconds = prevSeconds / intensityDecimal;
        targetText = formatSecondsToTime(targetSeconds);
        targetVal = targetText;
        source = 'history';
      }
    }
  } else if (calcType === 'distance') {
    const lastEntry = lastWeights[normalizeString(exerciseName)];
    if (lastEntry) {
      // Real stored metres first (metric_dist_m, v1.14.0); the legacy
      // reps-string parse only applies to rows logged before the column
      // existed. Metres >= 1000 display as km, scaled consistently.
      let distM = lastEntry.distM != null ? Number(lastEntry.distM) : null;
      let prevDist = distM != null
        ? { val: distM, unit: distM >= 1000 ? 'km' : 'm' }
        : parseDistance(lastEntry.repsString);
      if (prevDist.val > 0) {
        const displayUnit = prevDist.unit === 'km' ? 'km' : 'm';
        const valInUnit = displayUnit === 'km' ? prevDist.val / 1000 : prevDist.val;
        const targetDist = valInUnit * intensityDecimal;
        targetText = (Math.round(targetDist * 10) / 10) + displayUnit;
        targetVal = targetText;
        source = 'history';
      }
    }
  } else if (calcType === 'weight') {
    const maxEntry = athleteMaxes[normalizeString(exerciseName)];
    if (maxEntry && maxEntry.oneRM > 0) {
      // Saved 1RM — Epley direction B (1RM -> load for N reps at X%).
      const oneRM = maxEntry.oneRM;
      const repMax = oneRM / (1 + 0.0333 * safeReps);
      const target = repMax * intensityDecimal;
      targetVal = Math.round(target);
      targetText = targetVal + 'kg';
      source = '1rm';
    } else {
      // No saved 1RM — recall the athlete's most recent proven weight for
      // this exercise, but ONLY at the exact prescribed reps and intensity.
      // No Epley estimation of the max from history: that would produce
      // unsafe loads. No exact match -> no suggestion (field stays empty).
      const recalled = recallLogbookWeight(logbookByExercise, exerciseName, reps, intensity);
      if (recalled > 0) {
        targetVal = recalled;
        targetText = recalled + 'kg';
        source = 'history';
      }
    }
  } else {
    // Standard exercises (no formula in the library) — same exact-match
    // recall rule.
    const recalled = recallLogbookWeight(logbookByExercise, exerciseName, reps, intensity);
    if (recalled > 0) {
      targetVal = recalled;
      targetText = recalled + 'kg';
      source = 'history';
      metricType = 'weight';
    }
  }
  return { text: targetText, val: targetVal, source: source, metric: metricType };
}

export default function ProgramViewer() {
  const [loading, setLoading] = useState(true);
  const [targetCalcs, setTargetCalcs] = useState({});
  const [error, setError] = useState(null);
  const [athletesData, setAthletesData] = useState([]);
  const [programData, setProgramData] = useState([]);
  const [libraryData, setLibraryData] = useState([]);
  const [athleteRowIndex, setAthleteRowIndex] = useState(null);
  const [athleteName, setAthleteName] = useState('');
  const [selectedProgram, setSelectedProgram] = useState('');
  // v1.13.0: tabbed info card state + entitlement-gated guidance sheets
  const [guidanceSheets, setGuidanceSheets] = useState([]);
  const [noteTab, setNoteTab] = useState('notes');   // 'notes' | 'video' | 'guidance'
  const [noteCardOpen, setNoteCardOpen] = useState(false);
  const [selectedSource, setSelectedSource] = useState(null); // 'mine' | 'public' — which panel the tap came from
  const [viewerOpen, setViewerOpen] = useState(false);        // v1.11.2: full-screen workout view
  const [expandedVideos, setExpandedVideos] = useState(new Set());
  const [inputValues, setInputValues] = useState({});
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [showSrpeModal, setShowSrpeModal] = useState(false);
  const [pendingSets, setPendingSets] = useState(null);
  const [sessionDuration, setSessionDuration] = useState(60);
  const [sessionRpe, setSessionRpe] = useState(7);
  const [showProgramMedia, setShowProgramMedia] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [timerExpanded, setTimerExpanded] = useState(false);
  const [timerActive, setTimerActive] = useState(false);
  const [timeLeft, setTimeLeft] = useState(90);
  const [baseTime, setBaseTime] = useState(90);
  const [isEditingTimer, setIsEditingTimer] = useState(false);
  const [timerInputValue, setTimerInputValue] = useState('');
  const { userEmail } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // Session-linked entry (via a paperclip on a proposed session):
  // ?program=<program name>&session=<proposal UUID>
  const linkedProgramParam = searchParams.get('program') || '';
  const linkedSessionId = searchParams.get('session') || '';

  // v1.5.0: pods purchased via the shop (user_entitlements) are unioned
  // with admin-granted pods from the roster row.
  const [purchasedPods, setPurchasedPods] = useState([]);
  useEffect(() => {
    let mounted = true;
    fetchEntitledPods().then(res => { if (mounted) setPurchasedPods(res.pods || []); }).catch(() => {});
    return () => { mounted = false; };
  }, []);

  const activePods = useMemo(() => {
    if (athleteRowIndex === null || !athletesData.length) return [];
    const row = athletesData[athleteRowIndex] || [];
    const podsString = String(row[11] || '').toLowerCase();
    const granted = podsString.split(',').map(s => s.trim()).filter(Boolean);
    return Array.from(new Set([...granted, ...purchasedPods]));
  }, [athletesData, athleteRowIndex, purchasedPods]);

  useEffect(() => {
    if (!timerActive) return;
    const interval = setInterval(() => {
      setTimeLeft((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(interval);
  }, [timerActive]);

  useEffect(() => {
    if (timerActive && timeLeft === 0) {
      setTimerActive(false);
      try {
        const audio = new Audio('https://assets.mixkit.co/active_storage/sfx/995/995-preview.mp3');
        audio.volume = 1.0;
        audio.play();
      } catch {}
      setTimeLeft(baseTime);
    }
  }, [timerActive, timeLeft, baseTime]);

  const formatTimeStr = (seconds) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const adjustTimer = (amount) => {
    const newVal = Math.max(0, timeLeft + amount);
    setTimeLeft(newVal);
    setBaseTime(newVal);
  };

  const handleTimerClick = () => {
    setTimerActive(false);
    setIsEditingTimer(true);
    setTimerInputValue(formatTimeStr(timeLeft));
  };

  const handleTimerSubmit = (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    let newSeconds;
    if (timerInputValue.includes(':')) {
      const parts = timerInputValue.split(':');
      newSeconds = parseInt(parts[0] || 0) * 60 + parseInt(parts[1] || 0);
    } else {
      newSeconds = parseInt(timerInputValue || 0);
    }
    if (!isNaN(newSeconds)) {
      setTimeLeft(newSeconds);
      setBaseTime(newSeconds);
    }
    setIsEditingTimer(false);
  };

  useEffect(() => {
    if (userEmail) loadData(true);
  }, [userEmail]);

   async function loadData(useCache = false) {
    try {
      if (!userEmail) { setError('Not authenticated'); setLoading(false); return; }
      const cached = localStorage.getItem('fp_program_data_v2');
      if (useCache && cached) {
        try {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed.headers) && Array.isArray(parsed.rowData)) {
            setAthletesData([parsed.headers, parsed.rowData]);
            setAthleteRowIndex(1);
            if (parsed.name) setAthleteName(parsed.name);
          }
          setProgramData(Array.isArray(parsed.programs) ? parsed.programs : []);
          setLibraryData(Array.isArray(parsed.library) ? parsed.library : []);
          setLoading(false);
          refreshData();
          return;
        } catch {}
      }
      const programsFetch = fetchPrograms().catch(() => ({ programs: [] }));
      const libraryFetch = fetchLibrary().catch(() => ({ library: [] }));
      let athleteResult = { status: 'Error' };
      let athleteOk = false;
      for (let athleteAttempt = 0; athleteAttempt < 2 && !athleteOk; athleteAttempt++) {
        athleteResult = await getAthleteByEmail(userEmail).catch(() => ({ status: 'Error' }));
        if (athleteResult && athleteResult.status === 'Success') {
          athleteOk = true;
        } else if (athleteAttempt < 1) {
          await new Promise(resolve => setTimeout(resolve, 1500));
        }
      }
      if (!athleteOk) {
        setError('Database connection is weak right now. Please refresh.');
        setLoading(false);
        return;
      }
      const [progRes, libRes] = await Promise.all([programsFetch, libraryFetch]);
      const progRows = Array.isArray(progRes.programs) ? progRes.programs : [];
      const libRows = Array.isArray(libRes.library) ? libRes.library : [];
      const name = String(athleteResult.athleteName || athleteResult.name || userEmail.split('@')[0]).trim();
      setAthletesData([athleteResult.headers, athleteResult.rowData]);
      setAthleteRowIndex(1);
      setAthleteName(name);
      setProgramData(progRows);
      setLibraryData(libRows);
      localStorage.setItem('fp_program_data_v2', JSON.stringify({
        headers: athleteResult.headers,
        rowData: athleteResult.rowData,
        name: name,
        programs: progRows,
        library: libRows,
        cachedAt: new Date().toISOString()
      }));
      setLoading(false);
    } catch {
      setError('Failed to load data.');
      setLoading(false);
    }
  }

  async function refreshData() {
    try {
      const athleteResult = await getAthleteByEmail(userEmail).catch(() => ({ status: 'Error' }));
      const [progRes, libRes] = await Promise.all([
        fetchPrograms().catch(() => ({ programs: [] })),
        fetchLibrary().catch(() => ({ library: [] }))
      ]);
      if (athleteResult && athleteResult.status === 'Success' && Array.isArray(athleteResult.headers) && Array.isArray(athleteResult.rowData)) {
        const progRows = Array.isArray(progRes.programs) ? progRes.programs : [];
        const libRows = Array.isArray(libRes.library) ? libRes.library : [];
        const name = String(athleteResult.athleteName || athleteResult.name || userEmail.split('@')[0]).trim();
        setAthletesData([athleteResult.headers, athleteResult.rowData]);
        setAthleteRowIndex(1);
        setAthleteName(name);
        setProgramData(progRows);
        setLibraryData(libRows);
        localStorage.setItem('fp_program_data_v2', JSON.stringify({
          headers: athleteResult.headers,
          rowData: athleteResult.rowData,
          name: name,
          programs: progRows,
          library: libRows,
          cachedAt: new Date().toISOString()
        }));
      }
    } catch {}
  }
  const assignedPrograms = useMemo(() => {
    if (athleteRowIndex === null || !athletesData.length) return [];
    const headers = athletesData[0] || [];
    let assignColIndex = -1;
    for (let c = 0; c < headers.length; c++) {
      if (String(headers[c] || '').trim().toLowerCase() === 'program assignment') { assignColIndex = c; break; }
    }
    if (assignColIndex === -1) return [];
    const assignedStr = String((athletesData[athleteRowIndex] || [])[assignColIndex] || '').trim();
    if (!assignedStr) return [];
    return assignedStr.split(',').map(s => s.trim()).filter(Boolean);
  }, [athletesData, athleteRowIndex]);

  // v1.14.2: the program UUIDs behind the assigned names — used to pick the
  // right copy when the same program name exists from multiple owners.
  const assignedProgramIds = useMemo(() => {
    if (athleteRowIndex === null || !athletesData.length) return [];
    const headers = athletesData[0] || [];
    let idColIndex = -1;
    for (let c = 0; c < headers.length; c++) {
      if (String(headers[c] || '').trim().toLowerCase() === 'program ids') { idColIndex = c; break; }
    }
    if (idColIndex === -1) return [];
    const idStr = String((athletesData[athleteRowIndex] || [])[idColIndex] || '').trim();
    if (!idStr) return [];
    return idStr.split(',').map(s => s.trim()).filter(Boolean);
  }, [athletesData, athleteRowIndex]);

  const publicPrograms = useMemo(() => {
    if (!programData.length) return [];
    const map = {};
    programData.slice(1).forEach(row => {
      const name = String(row[0] || '').trim();
      const privacy = String(row[10] || '').trim().toUpperCase();
      if (!name) return;
      if (privacy === 'PUBLIC' && !map[name]) { map[name] = { name, exercises: new Set(), phases: new Set() }; }
      if (map[name]) {
        const ex = String(row[3] || '').trim();
        if (ex) map[name].exercises.add(ex);
        map[name].phases.add(String(row[2] || 'Work Block').trim());
      }
    });
    return Object.values(map).sort((a, b) => a.name.localeCompare(b.name));
  }, [programData]);

  const coachNote = useMemo(() => {
    if (!selectedProgram || !programData.length) return '';
    const rows = programData.slice(1).filter(r => String(r[0] || '').trim() === selectedProgram);
    if (!rows.length) return '';
    const note = String(rows[0][9] || '').trim();
    return note && note.toLowerCase() !== 'undefined' ? note : '';
  }, [selectedProgram, programData]);

  const programMediaUrl = useMemo(() => {
    if (!selectedProgram || !programData.length) return '';
    const rows = programData.slice(1).filter(r => String(r[0] || '').trim() === selectedProgram);
    if (!rows.length) return '';
    const url = String(rows[0][12] || '').trim();
    return url && url.toLowerCase() !== 'undefined' ? url : '';
  }, [selectedProgram, programData]);

  const programCategory = useMemo(() => {
    if (!selectedProgram || !programData.length) return 'Gym Workout';
    const firstRow = programData.slice(1).find(r => String(r[0] || '').trim() === selectedProgram);
    if (!firstRow) return 'Gym Workout';
    const cat = String(firstRow[1] || '').trim();
    const VALID_SESSION_TYPES = ['Gym Workout', 'Field Session', 'Competition', 'Conditioning', 'Rehabilitation', 'Recovery', 'Speed / Agility', 'Prehabilitation', 'Other'];
    return VALID_SESSION_TYPES.includes(cat) ? cat : 'Gym Workout';
  }, [selectedProgram, programData]);

  const workoutGroups = useMemo(() => {
    if (!selectedProgram || !programData.length) return [];
    let rows = programData.slice(1).filter(r => String(r[0] || '').trim() === selectedProgram);
    // v1.14.2: same-named programs from multiple owners — keep only the copy
    // actually assigned to this athlete (matched by id). Falls back to the
    // name match when no id data exists (legacy caches, unassigned viewing).
    if (rows.length > 1 && assignedProgramIds.length > 0) {
      const assignedRows = rows.filter(r => assignedProgramIds.includes(String(r[14] || '')));
      if (assignedRows.length > 0) rows = assignedRows;
    }
    if (!rows.length) return [];
    const groups = [];
    let currentGroup = null;
    rows.forEach((row, index) => {
      const phase = String(row[2] || '').trim() || 'Work Block';
      const name = String(row[3] || '').trim() || 'Unknown Exercise';
      const numSets = parseInt(String(row[4] || '').trim(), 10) || 1;
      const reps = String(row[5] || '').trim() || '1';
      const intensity = String(row[6] || '').trim();
      const tempo = String(row[7] || '').trim();
      const rest = String(row[8] || '').trim();
      if (!currentGroup || currentGroup.name !== name || currentGroup.phase !== phase) {
        if (currentGroup) groups.push(currentGroup);
        let advanced = null;
        try { if (row.length > 13 && row[13]) { advanced = JSON.parse(String(row[13])); } } catch {}
        currentGroup = { id: 'ex_' + index, phase, name, details: [], baseLift: '', multiplier: 1.0, videoUrl: '', ytId: null, advanced };
      }
      for (let s = 0; s < numSets; s++) {
        currentGroup.details.push({ sets: '1', reps, intensity, tempo, rest });
      }
    });
    if (currentGroup) groups.push(currentGroup);
    const libMap = new Map();
    for (let k = 1; k < libraryData.length; k++) {
      const libRow = libraryData[k];
      if (!libRow) continue;
      const libName = normalizeString(libRow[0]);
      if (libName && !libMap.has(libName)) { libMap.set(libName, libRow); }
    }
    groups.forEach(group => {
      const normalizedName = normalizeString(group.name);
      const libRow = libMap.get(normalizedName);
      if (libRow) {
        group.baseLift = libRow.length > 3 ? String(libRow[3] || '').trim() : '';
        group.multiplier = (libRow.length > 4 && String(libRow[4] || '').trim() !== '') ? parseFloat(libRow[4]) : 1.0;
        const rawVid = String(libRow[1] || '').trim();
        group.videoUrl = extractMediaUrl(rawVid);
        group.ytId = getYouTubeId(rawVid);
      }
    });
    return groups;
  }, [selectedProgram, programData, libraryData, assignedProgramIds]);

  useEffect(() => {
    if (!athleteName || !workoutGroups.length || !libraryData.length) return;
    let cancelled = false;
    async function fetchAndCalcTargets() {
      let maxesResp = { status: 'Error', maxes: {} };
      try { maxesResp = await getLatestMaxes(athleteName); } catch { maxesResp = { status: 'Error', maxes: {} }; }
      const athleteMaxes = {};
      if (maxesResp.status === 'Success' && maxesResp.maxes) {
        Object.keys(maxesResp.maxes).forEach(key => { athleteMaxes[normalizeString(key)] = { oneRM: maxesResp.maxes[key] }; });
      }
      const lastWeights = {};
      const logbookByExercise = {};
      try {
        const logbookResp = await fetchLogbookByAthlete(athleteName);
        if (!cancelled && logbookResp.status === 'Success' && logbookResp.data) {
          const logData = logbookResp.data;
          // Group every logged set per exercise (newest first) for the recall rule
          logData.forEach(entry => {
            const normEx = normalizeString(entry.ex);
            if (!normEx) return;
            if (!logbookByExercise[normEx]) logbookByExercise[normEx] = [];
            logbookByExercise[normEx].push({ wt: entry.wt || 0, reps: entry.reps, intensity: entry.intensity, date: entry.date, timeS: entry.timeS, distM: entry.distM });
          });
          const uniqueExercises = [...new Set(workoutGroups.map(g => g.name))];
          uniqueExercises.forEach(exName => {
            const normEx = normalizeString(exName);
            const found = logData.find(entry => normalizeString(entry.ex) === normEx);
            if (found) { lastWeights[normEx] = { weight: found.wt || 0, repsString: String(found.reps || ''), timeS: found.timeS, distM: found.distM }; }
          });
        }
      } catch {}
      if (cancelled) return;
      const calcs = {};
      workoutGroups.forEach(group => {
        group.details.forEach((set, idx) => {
          const inputKey = group.id + '_' + idx;
          calcs[inputKey] = calculateTargetLoad(libraryData, athleteMaxes, lastWeights, group.name, set.reps, set.intensity, logbookByExercise);
        });
      });
      setTargetCalcs(calcs);
    }
    fetchAndCalcTargets();
    return () => { cancelled = true; };
  }, [athleteName, workoutGroups, libraryData]);

  const phaseSections = useMemo(() => {
    const phaseMap = { 'warm up': 'Warm Up', 'warmup': 'Warm Up', 'work block': 'Work Block', 'workblock': 'Work Block', 'cool down': 'Cool Down', 'cooldown': 'Cool Down' };
    const sections = [
      { title: 'Warm Up', items: [], color: '#fd7e14' },
      { title: 'Work Block', items: [], color: '#22c55e' },
      { title: 'Other Content', items: [], color: '#888888' },
      { title: 'Cool Down', items: [], color: '#ef4444' },
    ];
    workoutGroups.forEach(g => {
      const phaseKey = String(g.phase || '').toLowerCase().trim();
      const normalizedPhaseTitle = phaseMap[phaseKey] || 'Other Content';
      const section = sections.find(s => s.title === normalizedPhaseTitle);
      if (section) section.items.push(g);
    });
    return sections.filter(s => s.items.length > 0);
  }, [workoutGroups]);

  function handleProgramChange(progName, source) {
    // Accordion source: which panel the workout expands in. Auto-detect so
    // the session-linked paperclip auto-open lands in the right panel.
    if (!source) {
      if (assignedPrograms.includes(progName)) source = 'mine';
      else if (publicPrograms.some(p => p.name === progName)) source = 'public';
    }
    setSelectedSource(progName ? source : null);
    setSelectedProgram(progName);
    setViewerOpen(progName ? true : false); // v1.11.2: tap a program name -> full-screen workout
    setInputValues({});
    setSaveSuccess(false);
    setShowProgramMedia(false);
    setNoteTab('notes');          // v1.13.0: the info card resets per program
    setNoteCardOpen(false);
    const restTimes = [];
    programData.slice(1).forEach(row => {
      if (String(row[0] || '').trim() === progName) {
        const rest = String(row[8] || '').trim();
        if (rest) restTimes.push(rest);
      }
    });
    if (restTimes.length > 0) {
      const counts = {};
      let maxCount = 0;
      let mostCommon = '90s';
      restTimes.forEach(rt => {
        counts[rt] = (counts[rt] || 0) + 1;
        if (counts[rt] > maxCount) { maxCount = counts[rt]; mostCommon = rt; }
      });
      const secMatch = mostCommon.match(/(\d+)/);
      if (secMatch) {
        let secs = parseInt(secMatch[1], 10);
        if (mostCommon.toLowerCase().includes('m')) secs *= 60;
        setTimeLeft(secs);
        setBaseTime(secs);
      }
    } else {
      setTimeLeft(90);
      setBaseTime(90);
    }
  }

  // Session-linked entry (paperclip on a proposed session): auto-select the
  // attached program once program data has loaded, so it opens exactly as
  // any of the athlete's assigned programs would.
  useEffect(() => {
    if (!linkedProgramParam || !programData.length) return;
    const exists = programData.slice(1).some(r => String(r[0] || '').trim() === linkedProgramParam);
    if (exists && selectedProgram !== linkedProgramParam) handleProgramChange(linkedProgramParam);
  }, [linkedProgramParam, programData, selectedProgram, handleProgramChange]);

  // v1.13.0: plan guidance sheets for the open program. Entitlement-gated
  // server-side; the client sorts by purchased_at desc — the first row is
  // the RESOLVED sheet (most recent purchase wins), the rest render collapsed
  // under \"Also applies to you\". Zero rows when the athlete owns nothing
  // containing this program: no Guidance tab, no strip, no errors.
  useEffect(() => {
    if (!selectedProgram) { setGuidanceSheets([]); return; }
    let alive = true;
    fetchProgramGuidance(selectedProgram).then(res => {
      if (!alive) return;
      const sheets = (res.sheets || []).sort((a, b) => new Date(b.purchased_at) - new Date(a.purchased_at));
      setGuidanceSheets(sheets);
    }).catch(() => { if (alive) setGuidanceSheets([]); });
    return () => { alive = false; };
  }, [selectedProgram]);
  const resolvedSheet = guidanceSheets.length > 0 ? guidanceSheets[0] : null;
  const resolvedGuidance = resolvedSheet ? (resolvedSheet.athlete_guidance || null) : null;
  const redFlags = resolvedGuidance && Array.isArray(resolvedGuidance.red_flags) ? resolvedGuidance.red_flags : [];

  function toggleMedia(groupId) {
    setExpandedVideos(prev => {
      const next = new Set(prev);
      if (next.has(groupId)) { next.delete(groupId); } else { next.add(groupId); }
      return new Set(next);
    });
  }

  // Pill consistency: the info-card pills (Notes / Video / Guidance) toggle the
  // card just like the exercise Media pill - clicking the active, open pill
  // collapses the card; clicking any other pill opens it on that tab. The
  // chevron remains an independent open/close control.
  function handleInfoTab(tab) {
    if (noteCardOpen && noteTab === tab) {
      setNoteCardOpen(false);
    } else {
      setNoteTab(tab);
      setNoteCardOpen(true);
    }
  }

  function handleInputChange(groupId, detailIdx, field, value) {
    const key = groupId + '_' + detailIdx;
    setInputValues(prev => ({ ...prev, [key]: { ...prev[key], [field]: value } }));
  }

  function handleSaveClick() {
    if (!workoutGroups.length) return;
    const setsToLog = [];
    workoutGroups.forEach(group => {
      const targets = group.advanced?.targets || {};
      group.details.forEach((set, idx) => {
        const key = group.id + '_' + idx;
        const input = inputValues[key] || {};
        const targetData = targetCalcs[key] || { val: '', metric: '' };
        const hasValue = (v) => v !== undefined && v !== null && String(v).trim() !== '';
        const enteredWt = hasValue(input.wt) ? String(input.wt).trim() : '';
        const presetWt = hasValue(targets.weight) ? String(targets.weight).trim() : '';
        const calcWt = targetData.metric === 'weight' && hasValue(targetData.val) ? String(targetData.val) : '';
        const wt = enteredWt || presetWt || calcWt;
        const parsedWt = parseFloat(wt);
        const wtNum = Number.isFinite(parsedWt) ? parsedWt : 0;
        const rp = hasValue(input.reps) ? String(input.reps).trim() : (String(set.reps || '').trim() || '0');
        const tm = hasValue(input.time) ? String(input.time).trim() : (hasValue(targets.time) ? String(targets.time).trim() : (targetData.metric === 'time' && hasValue(targetData.val) ? String(targetData.val) : ''));
        const dst = hasValue(input.dist) ? String(input.dist).trim() : (hasValue(targets.distance) ? String(targets.distance).trim() : (targetData.metric === 'distance' && hasValue(targetData.val) ? String(targetData.val) : ''));
        const finalReps = [`${rp}`];
        if (hasValue(tm)) finalReps.push(`${tm}`);
        if (hasValue(dst)) finalReps.push(`${dst}`);
        const repsString = finalReps.join(' | ');
        // Separate parsed actuals for the logbook metric columns - the joined
        // reps string is for display only. tm/dst already resolve in priority
        // order (athlete input, then prescribed target, then calculated).
        // Time is stored in SECONDS; distance in METRES (km normalized) so
        // recall is unit-safe regardless of how it was entered.
        const timeNum = tm ? (parseTimeToSeconds(tm) || null) : null;
        const distParsed = dst ? parseDistance(dst) : null;
        const distNum = (distParsed && distParsed.val > 0)
          ? distParsed.val * (distParsed.unit === 'km' ? 1000 : 1)
          : null;
        setsToLog.push({ exercise: group.name, weight: wtNum, reps: repsString, intensity: String(set.intensity || '').trim(), time: timeNum, dist: distNum });
      });
    });
    if (!setsToLog.length) { alert('Nothing to save.'); return; }
    // Always collect duration + session RPE: the database requires RPE (1-10)
    // on every session_logs row, so a save can no longer happen without it —
    // and the actuals are worth capturing regardless of which pods are on.
    setPendingSets(setsToLog);
    setShowSrpeModal(true);
  }

  async function executeSave(setsToLog, dur = null, rpeVal = null) {
    if (!Array.isArray(setsToLog) || setsToLog.length === 0) { setSaving(false); return; }
    setSaving(true);
    const loggedProgStr = selectedProgram;
    const sessionCategory = programCategory || 'Gym Workout';
    const payload = { athlete: athleteName, prog: loggedProgStr, sets: setsToLog };
    if (dur !== null && rpeVal !== null) {
      // The sRPE modal actuals ride INTO saveSession — ONE session_logs write
      // does everything now. When linkedSessionId is set, saveSession attaches
      // the row to the proposal (session_id) so the schedule flips to
      // "Actual"; the old flow wrote a SECOND row through saveScheduleSession,
      // which double-logged — and its 0-RPE partner row is what violated the
      // session_logs_actual_rpe_check constraint.
      payload.sessionId = linkedSessionId || null;
      payload.type = sessionCategory;
      payload.duration = dur;
      payload.rpe = rpeVal;
      payload.location = 'App Logged';
      payload.notes = `Program: ${loggedProgStr}`;
    }
    // supabase-js requests have no default timeout: one hung request used to
    // leave this modal stuck on "Saving..." forever with no error and no way
    // to recover (SE1). Race a hard timeout so the button always comes back
    // with an honest error, and reset `saving` in a finally so it can never
    // stick regardless of which path the save takes.
    try {
      const TIMEOUT_MS = 60000;
      let timerId = null;
      const timer = new Promise((_, reject) => {
        timerId = setTimeout(() => reject(new Error('Request timed out')), TIMEOUT_MS);
      });
      try {
        const res = await Promise.race([saveSession(payload), timer]);
        if (res.status === 'Success') {
          if (res.warnings && res.warnings.length > 0) {
            alert('Session saved, but some exercises could not be logged: ' + res.warnings.join('; '));
          }
          setSaveSuccess(true);
          setShowSrpeModal(false);
          setTimeout(() => navigate(linkedSessionId ? '/athlete-schedule' : '/athlete-hub'), 2000);
        } else {
          alert('Save failed: ' + (res.message || 'Unknown error'));
        }
      } finally {
        if (timerId) clearTimeout(timerId);
      }
    } catch (err) {
      alert(err && err.message === 'Request timed out'
        ? 'The save took too long — check your connection and try again. If it keeps failing, your sets may not have been logged.'
        : 'Network error. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  const getInputClass = (targetData, inputType, overrideExists) => {
    let base = "pv-input pv-input-text";
    if (inputType === 'weight') base = "pv-input pv-input-kg";
    if (targetData.metric === inputType && targetData.source !== 'none' && !overrideExists) {
      return `${base} ${targetData.source === 'history' ? 'pv-input-history' : 'pv-input-calc'}`;
    }
    return base;
  };

  if (loading) {
    return (
      <div className="pv-container"><div className="pv-body"><h2 style={{ fontSize: '24px', color: '#008ed3', marginBottom: '16px', fontWeight: '700' }}>Today's Workout</h2><p className="pv-placeholder">Loading program data...</p></div><HelpButton pageName="Program View" position="bottom-right" /></div>
    );
  }

  if (error) {
    return (
      <div className="pv-container"><div className="pv-body"><h2 style={{ fontSize: '24px', color: '#008ed3', marginBottom: '16px', fontWeight: '700' }}>Today's Workout</h2><p className="pv-error">{error}</p></div><HelpButton pageName="Program View" position="bottom-right" /></div>
    );
  }

  // v1.11.2: the workout detail renders as an accordion INSIDE the panel
  // that owns the selected program (see pv-program-detail usage below).
  const detailBody = (
    <>
        {/* v1.13.0: print metadata — renders in print output only */}
        <div className="pv-print-only pv-print-meta">
          <b>{selectedProgram}</b> — {athleteName} — printed {new Date().toLocaleDateString()}
        </div>

        {/* v1.13.0: ONE info card — tabbed Notes / Video / Guidance, sharing
            the same card space, collapsible to the tab row. Guidance sheets
            come only from owned bundle products (RPC-gated). */}
        {(coachNote || programMediaUrl || guidanceSheets.length > 0) && (
          <div className={`pv-coach-note${noteCardOpen ? '' : ' pv-info-collapsed'}`}>
            <div className="pv-info-tabs">
              {coachNote && (
                <button className={`pv-info-tab${noteTab === 'notes' ? ' active' : ''}`} onClick={() => handleInfoTab('notes')}>
                  <MessageSquare size={13} /> Notes
                </button>
              )}
              {programMediaUrl && (
                <button className={`pv-info-tab${noteTab === 'video' ? ' active' : ''}`} onClick={() => handleInfoTab('video')}>
                  <Video size={13} /> {getMediaType(programMediaUrl) === 'audio' ? 'Audio' : (programMediaUrl.toLowerCase().includes('.png') || programMediaUrl.toLowerCase().includes('.jpg')) ? 'Image' : 'Video'}
                </button>
              )}
              {guidanceSheets.length > 0 && (
                <button className={`pv-info-tab${noteTab === 'guidance' ? ' active' : ''}`} onClick={() => handleInfoTab('guidance')}>
                  <ShieldAlert size={13} /> Guidance
                </button>
              )}
              <button className="pv-info-collapse" title={noteCardOpen ? 'Collapse' : 'Expand'} onClick={() => setNoteCardOpen(o => !o)}>
                {noteCardOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>
            </div>
            {/* Safety-critical: the red-flag strip persists in the collapsed
                state regardless of active tab — never two taps away. */}
            {!noteCardOpen && redFlags.length > 0 && (
              <button className="pv-redflag-strip" onClick={() => { setNoteTab('guidance'); setNoteCardOpen(true); }}>
                <ShieldAlert size={12} /> Red flags: {redFlags[0]}{redFlags.length > 1 ? ` (+${redFlags.length - 1} more)` : ''}
              </button>
            )}
            {noteCardOpen && noteTab === 'notes' && coachNote && <p>{coachNote}</p>}
            {noteCardOpen && noteTab === 'video' && programMediaUrl && (
              <div style={{ marginTop: '12px' }}>
                {getYouTubeId(programMediaUrl) ? (
                  <div style={{ position: 'relative', paddingBottom: '56.25%', height: 0, overflow: 'hidden', borderRadius: '8px' }}>
                    <iframe src={`https://www.youtube.com/embed/${getYouTubeId(programMediaUrl)}?autoplay=1&rel=0`} style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', border: 0 }} allowFullScreen title="Coach Program Media" />
                  </div>
                ) : (programMediaUrl.toLowerCase().includes('.png') || programMediaUrl.toLowerCase().includes('.jpg')) ? (
                  <img src={programMediaUrl} alt="Program Media" style={{ width: '100%', maxHeight: '400px', objectFit: 'contain', borderRadius: '8px' }} />
                ) : getMediaType(programMediaUrl) === 'audio' ? (
                  <audio src={programMediaUrl} controls preload="metadata" style={{ width: '100%' }} />
                ) : (
                  <video controls playsInline preload="metadata" controlsList="nodownload" style={{ width: '100%', borderRadius: '8px' }}>
                    <source src={programMediaUrl} type="video/mp4" />
                  </video>
                )}
              </div>
            )}
            {noteCardOpen && noteTab === 'guidance' && (
              <div>
                <p className="pv-guidance-attribution">Guidance from: {resolvedSheet.product_name}</p>
                <GuidanceSections g={resolvedGuidance} />
                {guidanceSheets.length > 1 && (
                  <div className="pv-guidance-extra">
                    <p className="pv-guidance-extra-title">Also applies to you:</p>
                    {guidanceSheets.slice(1).map(s => (
                      <details key={s.product_id}>
                        <summary>{s.product_name}</summary>
                        <div style={{ paddingTop: 4 }}>
                          <GuidanceSections g={s.athlete_guidance} />
                        </div>
                      </details>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {workoutGroups.length === 0 && selectedProgram && (
          <p className="pv-placeholder">No exercises found for this program.</p>
        )}
        {phaseSections.map(section => (
          <div key={section.title} className="pv-phase-card" style={{ borderTopColor: section.color }}>
            <div className="pv-phase-header" style={{ backgroundColor: section.color, color: '#fff' }}>{section.title}</div>
            <div className="pv-phase-body" style={{ "--phase-color": section.color }}>
              {section.items.map(group => {
                const hasMedia = group.videoUrl || group.ytId;
                const isImage = group.videoUrl && (group.videoUrl.toLowerCase().includes('.png') || group.videoUrl.toLowerCase().includes('.jpg'));
                const isSuperset = group.advanced?.setType === 'superset';
                const isDrop = group.advanced?.setType === 'drop';
                const exec = group.advanced?.execution;
                const metrics = group.advanced?.metrics || { weight: true };
                const targets = group.advanced?.targets || {};
                return (
                  <div key={group.id} style={{ position: 'relative' }}>
                    {isSuperset && <div className="superset-bracket"></div>}
                    <div className="pv-exercise-header">
                      <h4 className="pv-exercise-name">
                        {isSuperset && <span title="Superset">🔗</span>}
                        {group.name}
                        {isDrop && (
                          <img src="/drop-set-icon.png" alt="Drop Set 📉" style={{ width: '20px', height: '20px' }} onError={(e) => { e.target.style.display='none'; e.target.insertAdjacentText('afterend', '📉'); }} />
                        )}
                        {exec === 'uni-both' && <span className="uni-dot" title="Unilateral">U</span>}
                        {exec === 'uni-left' && <span className="uni-dot" title="Left Only">L</span>}
                        {exec === 'uni-right' && <span className="uni-dot" title="Right Only">R</span>}
                      </h4>
                      {hasMedia && (
                        <button className="pv-video-toggle" style={{ color: section.color, borderColor: section.color, background: `${section.color}0D` }} onClick={() => toggleMedia(group.id)}>{isImage ? <ImageIcon size={12} /> : <Video size={12} />} Media</button>
                      )}
                    </div>
                    {hasMedia && expandedVideos.has(group.id) && (
                      <div style={{ padding: isImage ? '10px' : '0', marginTop: '8px' }}>
                        {group.ytId ? (
                          <div style={{ position: 'relative', paddingBottom: '56.25%', height: 0, overflow: 'hidden', borderRadius: '4px' }}>
                            <iframe src={`https://www.youtube.com/embed/${group.ytId}?autoplay=1&rel=0`} style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', border: 0 }} allowFullScreen title={group.name} />
                          </div>
                        ) : isImage ? (
                          <img src={group.videoUrl} alt={group.name} style={{ width: '100%', maxHeight: '40vh', objectFit: 'contain', borderRadius: '4px' }} />
                        ) : (
                          <video key={group.videoUrl} autoPlay controls playsInline preload="metadata" controlsList="nodownload" style={{ width: '100%', borderRadius: '4px' }}>
                            <source src={group.videoUrl} type="video/mp4" />
                          </video>
                        )}
                      </div>
                    )}
                    {group.details.map((set, idx) => {
                      const inputKey = group.id + '_' + idx;
                      const input = inputValues[inputKey] || {};
                      const targetData = targetCalcs[inputKey] || { text: '', val: '', source: 'none', metric: '' };
                      let customTargetDisplay = '';
                      if (metrics.weight && targets.weight) customTargetDisplay += `🏋️ ${targets.weight} `;
                      if (metrics.time && targets.time) customTargetDisplay += `⏱️ ${targets.time} `;
                      if (metrics.distance && targets.distance) customTargetDisplay += `📏 ${targets.distance} `;
                      let calcDisplay = '';
                      if (targetData.text && !targets[targetData.metric]) {
                        if (targetData.metric === 'weight') calcDisplay = `🏋️ ${targetData.text}`;
                        if (targetData.metric === 'time') calcDisplay = `⏱️ ${targetData.text}`;
                        if (targetData.metric === 'distance') calcDisplay = `📏 ${targetData.text}`;
                      }
                      const finalTargetDisplay = (customTargetDisplay + calcDisplay).trim();
                      return (
                        <div key={idx} className="pv-set-row">
                          <div className="pv-set-info">
                            <div className="pv-set-label">
                              <strong>Set {idx + 1}:</strong> {set.reps} reps {set.intensity ? '@ ' + set.intensity + '%' : ''}
                            </div>
                            {(set.tempo || set.rest) && (
                              <div className="pv-set-meta">
                                {set.tempo && <>Tempo: <span style={{ color: '#555' }}>{set.tempo}</span>{set.rest ? ' | ' : ''}</>}
                                {set.rest && <>Rest: <span style={{ color: '#555' }}>{set.rest}</span></>}
                              </div>
                            )}
                            {finalTargetDisplay && (
                              <div className="pv-target"> Target: <span className="pv-target-value" style={{ color: section.color }}>{finalTargetDisplay}</span></div>
                            )}
                          </div>
                          <div className="pv-inputs" style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            <div className="pv-input-group">
                              <span className="pv-input-label">reps</span>
                              {/* Numeric pad on mobile: the reps input was type="text", so tapping it opened the full text keyboard while the kg field (type="number") correctly opened a numeric pad. type="number" + inputMode="numeric" mirrors the kg field. Safe for time exercises too: their actuals live in the time/dist fields, and a bare number parses identically to "35s" everywhere the reps string is read. The dist/time metric fields keep type="text" (targets like "400m" / "1:30" must stay enterable) but add inputMode="decimal" so the numeric pad opens by default on mobile; both parsers accept a bare number (parseDistance defaults the unit to m, parseTimeToSeconds to s), and Android's numeric layout still offers a switch back to letters. */}
                              <input type="number" min="0" inputMode="numeric" className="pv-input pv-input-text" placeholder={set.reps || '--'} value={input.reps || ''} onChange={e => handleInputChange(group.id, idx, 'reps', e.target.value)} />
                            </div>
                            {metrics.distance && (
                              <div className="pv-input-group">
                                <span className="pv-input-label">dist</span>
                                <input type="text" inputMode="decimal" className={getInputClass(targetData, 'distance', targets.distance)} placeholder={targets.distance || (targetData.metric === 'distance' && targetData.val ? targetData.val : '--')} value={input.dist || ''} onChange={e => handleInputChange(group.id, idx, 'dist', e.target.value)} />
                              </div>
                            )}
                            {metrics.time && (
                              <div className="pv-input-group">
                                <span className="pv-input-label">time</span>
                                <input type="text" inputMode="decimal" className={getInputClass(targetData, 'time', targets.time)} placeholder={targets.time || (targetData.metric === 'time' && targetData.val ? targetData.val : '--')} value={input.time || ''} onChange={e => handleInputChange(group.id, idx, 'time', e.target.value)} />
                              </div>
                            )}
                            {metrics.weight && (
                              <div className="pv-input-group">
                                <span className="pv-input-label">kg</span>
                                <input type="number" className={getInputClass(targetData, 'weight', targets.weight)} placeholder={parseFloat(targets.weight) || (targetData.metric === 'weight' && targetData.val ? targetData.val : '--')} value={input.wt || ''} onChange={e => handleInputChange(group.id, idx, 'wt', e.target.value)} />
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
        {workoutGroups.length > 0 && !saveSuccess && (
          <div className="pv-tracker">
            <button className="pv-save-btn" onClick={handleSaveClick} disabled={saving}>
              <Save size={18} /> {saving ? 'SAVING...' : 'SAVE & COMPLETE WORKOUT'}
            </button>
          </div>
        )}
        {saveSuccess && (
          <div className="pv-tracker">
            <p className="pv-success-msg"><CheckCircle size={18} /> Excellent work! Data logged to your history.</p>
          </div>
        )}
        {/* v1.13.0: next-program prompt — only in an unambiguous bundle
            context (exactly one owned bundle). Soft gating: the next program
            stays openable ahead of time. Shared adjunct programs (in several
            bundles) get no prompt. */}
        {guidanceSheets.length === 1 && resolvedSheet && resolvedSheet.bundle_program_count > 1 && (
          resolvedSheet.next_program_id ? (
            <div className="pv-next-program">
              <p><b>Finished {selectedProgram}?</b></p>
              {resolvedSheet.advance_criteria && <p>You advance when: {resolvedSheet.advance_criteria}</p>}
              {resolvedSheet.next_program_name && (
                <button onClick={() => handleProgramChange(resolvedSheet.next_program_name)}>
                  Open {resolvedSheet.next_program_name}
                </button>
              )}
            </div>
          ) : (
            <div className="pv-next-program pv-complete">
              <p>Plan complete — that was the last program in {resolvedSheet.product_name}.</p>
            </div>
          )
        )}
    </>
  );

  return (
    <div className="pv-container" style={{ paddingBottom: '100px' }}>
      <style>{`
        .pv-input-kg::-webkit-outer-spin-button, .pv-input-kg::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
        .pv-input-kg { -moz-appearance: textfield; width: 65px !important; text-align: center; }
        .pv-input-text { width: 80px !important; text-align: center; }
        .pv-input-history::placeholder { color: #1e293b; opacity: 1; font-weight: 700; }
        .pv-input-calc::placeholder { color: #94a3b8; font-weight: 500; }
        .uni-dot { display: inline-flex; align-items: center; justify-content: center; background-color: #4f46e5; color: white; font-weight: 800; font-size: 10px; width: 20px; height: 20px; border-radius: 50%; margin-left: 8px; vertical-align: middle; }
        .superset-bracket { position: absolute; left: -4px; top: -8px; bottom: -8px; width: 8px; border-left: 3px solid #008ed3; border-top: 3px solid #008ed3; border-bottom: 3px solid #008ed3; border-radius: 4px 0 0 4px; }
        /* Rest timer lives bottom-LEFT (help button owns bottom-right) and
           the page bottom padding keeps the save button above the pill zone. */
        .pv-floating-fab { position: fixed; bottom: 16px; left: 16px; background: rgba(15, 23, 42, 0.9); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); border: 1px solid rgba(255, 255, 255, 0.1); padding: 8px 16px; border-radius: 99px; display: flex; align-items: center; gap: 12px; box-shadow: 0 8px 32px rgba(0, 0, 0, 0.25); z-index: 9999; transition: all 0.3s ease; }
        .pv-floating-fab.is-active { box-shadow: 0 8px 32px rgba(0, 142, 211, 0.2); border-color: rgba(0, 142, 211, 0.3); }
        .pv-floating-fab.is-bubble { padding: 0; width: 46px; height: 46px; border-radius: 50%; justify-content: center; gap: 0; opacity: 0.75; }
        .pv-floating-fab.is-bubble:hover { opacity: 1; }
        .pv-fab-bubble { width: 100%; height: 100%; border: none; background: transparent; display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; }
        .pv-fab-collapsed { padding: 10px 24px; color: #f8fafc; font-size: 15px; font-weight: 600; cursor: pointer; border: none; background: transparent; display: flex; align-items: center; gap: 10px; }
        .pv-fab-collapsed:hover { color: #38bdf8; }
        .pv-timer-clock { font-family: 'SF Pro Display', -apple-system, monospace; font-size: 22px; font-weight: 600; min-width: 65px; text-align: center; color: #f8fafc; letter-spacing: 0.5px; transition: color 0.3s ease; }
        .pv-timer-clock.is-active-text { color: #38bdf8; }
        .pv-timer-clock.urgent { color: #ef4444; animation: pulse 1s infinite; }
        @keyframes pulse { 0% { opacity: 1; } 50% { opacity: 0.5; } 100% { opacity: 1; } }
        .pv-timer-btn { background: none; border: none; color: #94a3b8; cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 6px; border-radius: 50%; transition: all 0.2s; }
        .pv-timer-btn:hover { color: #ffffff; background-color: rgba(255, 255, 255, 0.1); }
        .pv-timer-play { background-color: #008ed3; color: white; padding: 10px; box-shadow: 0 4px 12px rgba(0, 142, 211, 0.3); }
        .pv-timer-play:hover { background-color: #0077b5; transform: scale(1.05); }
        .pv-timer-play.is-playing { background-color: #ef4444; box-shadow: 0 4px 12px rgba(239, 68, 68, 0.3); }
        .srpe-modal-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(15, 23, 42, 0.8); backdrop-filter: blur(4px); display: flex; justify-content: center; align-items: center; z-index: 10000; padding: 20px; }
        .srpe-modal-content { background: white; border-radius: 20px; width: 100%; max-width: 400px; padding: 24px; box-shadow: 0 20px 40px rgba(0,0,0,0.2); }
      `}</style>
      {showSrpeModal && (
        <div className="srpe-modal-overlay">
          <div className="srpe-modal-content">
            <h3 style={{ margin: '0 0 8px 0', fontSize: '20px', color: '#0f172a' }}>Session Complete!</h3>
            <p style={{ margin: '0 0 20px 0', fontSize: '14px', color: '#64748b' }}>Log your load for your training schedule.</p>
            <div style={{ marginBottom: '20px' }}>
              <label style={{ display: 'block', fontWeight: '700', marginBottom: '8px', color: '#334155' }}>Duration (Minutes)</label>
              <input type="number" min="1" value={sessionDuration} onChange={e => setSessionDuration(e.target.value)} style={{ width: '100%', padding: '12px', fontSize: '20px', fontWeight: 'bold', textAlign: 'center', borderRadius: '8px', border: '2px solid #e2e8f0', outline: 'none' }} />
            </div>
            <div style={{ marginBottom: '24px' }}>
              <label style={{ display: 'block', fontWeight: '700', marginBottom: '8px', color: '#334155' }}>Session RPE (1-10)</label>
              <div style={{ textAlign: 'center', fontSize: '24px', fontWeight: '900', color: '#f59e0b', marginBottom: '8px' }}>{sessionRpe}</div>
              <input type="range" min="1" max="10" step="1" value={sessionRpe} onChange={e => setSessionRpe(e.target.value)} style={{ width: '100%', accentColor: '#f59e0b' }} />
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#94a3b8', fontWeight: '600', marginTop: '4px' }}>
                <span>1 (Very Light)</span><span>10 (Max Effort)</span>
              </div>
            </div>
            <div style={{ display: 'flex', gap: '12px' }}>
              <button onClick={() => { setShowSrpeModal(false); setSaving(false); }} style={{ flex: 1, padding: '14px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#f8fafc', fontWeight: '700', color: '#475569', cursor: 'pointer' }}>Cancel</button>
              <button onClick={() => executeSave(pendingSets, sessionDuration, sessionRpe)} disabled={saving} style={{ flex: 1, padding: '14px', borderRadius: '8px', border: 'none', background: '#008ed3', color: 'white', fontWeight: '800', cursor: 'pointer' }}>{saving ? 'Saving...' : 'Submit & Save'}</button>
            </div>
          </div>
        </div>
      )}
      {selectedProgram && (
      <div className={`pv-floating-fab ${timerActive ? 'is-active' : ''} ${!(timerExpanded || timerActive) ? 'is-bubble' : ''}`}>
        {(timerExpanded || timerActive) ? (
          <>
            <button className="pv-timer-btn" onClick={() => { setTimerExpanded(false); setTimerActive(false); }}><X size={18} /></button>
            <div style={{ width: '1px', height: '24px', backgroundColor: 'rgba(255,255,255,0.15)', margin: '0 2px' }}></div>
            <button className="pv-timer-btn" onClick={() => adjustTimer(-15)}><Minus size={16} /></button>
            {isEditingTimer ? (
              <form onSubmit={handleTimerSubmit} style={{ margin: 0, padding: 0, display: 'flex' }}>
                <input autoFocus type="text" value={timerInputValue} onChange={e => setTimerInputValue(e.target.value)} onBlur={handleTimerSubmit} style={{ width: '65px', background: 'transparent', border: 'none', color: '#38bdf8', fontSize: '22px', fontWeight: '600', textAlign: 'center', outline: 'none' }} />
              </form>
            ) : (
              <div className={`pv-timer-clock ${timerActive ? 'is-active-text' : ''} ${timeLeft <= 10 && timeLeft > 0 && timerActive ? 'urgent' : ''}`} onClick={handleTimerClick} style={{ cursor: 'pointer' }}>{formatTimeStr(timeLeft)}</div>
            )}
            <button className="pv-timer-btn" onClick={() => adjustTimer(15)}><Plus size={16} /></button>
            <div style={{ width: '1px', height: '24px', backgroundColor: 'rgba(255,255,255,0.15)', margin: '0 2px' }}></div>
            <button className={`pv-timer-btn pv-timer-play ${timerActive ? 'is-playing' : ''}`} onClick={() => setTimerActive(!timerActive)}>{timerActive ? <Pause size={18} /> : <Play size={18} style={{ marginLeft: '2px' }} />}</button>
          </>
        ) : (
          <button className="pv-fab-bubble" onClick={() => setTimerExpanded(true)} title="Rest Timer" aria-label="Open rest timer"><Timer size={22} color="#38bdf8" /></button>
        )}
      </div>
      )}
      {/* v1.11.2: full-screen workout view — tapping a program name opens
          the workout full page; the back arrow (or tapping the program
          name) closes back down to the two program panels. Content is
          width-capped on large screens and centered. */}
      {selectedProgram && viewerOpen && (
        <div className="pv-fullscreen-workout">
          <div className="pv-page-heading pv-fullscreen-header">
            <button className="pv-back-btn" onClick={() => setViewerOpen(false)} aria-label="Back to programs">
              <ArrowLeft size={28} />
            </button>
            <h2 style={{ cursor: 'pointer' }} onClick={() => setViewerOpen(false)}>{selectedProgram}</h2>
          </div>
          <div className="pv-fullscreen-body">
            {detailBody}
          </div>
          <HelpButton pageName="Program View" position="bottom-right" />
        </div>
      )}
      <div className="pv-body">
        <div className="pv-page-heading">
          <button className="pv-back-btn" onClick={() => navigate(-1)}>
            <ArrowLeft size={28} />
          </button>
          <h2>Today's Workout</h2>
        </div>
        {athleteName && <p className="pv-welcome-msg">Welcome, {athleteName}</p>}
        <div className="pv-search-box">
          <input type="text" placeholder="Search programs..." value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
        </div>
        <div className="pv-panels">
          <div className="pv-panel">
            <div className="pv-panel-header">
              <h3 className="pv-panel-title" style={{ color: '#008ed3' }}><UserPlus size={20} style={{ verticalAlign: 'middle', marginRight: 8 }} /> My Programs</h3>
              <span className="pv-count-badge">{assignedPrograms.length}</span>
            </div>
            {assignedPrograms.length === 0 ? (
              <p className="pv-panel-empty">No programs assigned yet.</p>
            ) : (
              <div className="pv-program-buttons">
                {assignedPrograms.filter(prog => prog.toLowerCase().includes(searchQuery.toLowerCase())).map(prog => (
                  <button key={prog} className={`pv-program-btn ${selectedProgram === prog ? 'active' : ''}`} onClick={() => handleProgramChange(prog, 'mine')}><Play size={16} /> {prog}</button>
                ))}
              </div>
            )}
          </div>
          <div className="pv-panel">
            <div className="pv-panel-header">
              <h3 className="pv-panel-title" style={{ color: '#2e7d32' }}><Globe size={20} style={{ verticalAlign: 'middle', marginRight: 8 }} /> Public Programs</h3>
              <span className="pv-count-badge">{publicPrograms.length}</span>
            </div>
            {publicPrograms.length === 0 ? (
              <p className="pv-panel-empty">No public programs available.</p>
            ) : (
              <div className="pv-program-buttons">
                {publicPrograms.filter(prog => prog.name.toLowerCase().includes(searchQuery.toLowerCase())).map(prog => (
                  <button key={prog.name} className={`pv-program-btn ${selectedProgram === prog.name ? 'active' : ''}`} onClick={() => handleProgramChange(prog.name, 'public')}><Play size={16} /> {prog.name}</button>
                ))}
              </div>
            )}
          </div>
        </div>
        {!selectedProgram && (
          <p className="pv-placeholder">Select a program from above to view your workout.</p>
        )}

      </div>
      <HelpButton pageName="Program View" position="bottom-right" />
    </div>
  );
}