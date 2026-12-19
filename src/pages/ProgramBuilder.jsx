import { useState, useEffect, useMemo, useRef } from 'react';
import { Plus, Save, ArrowUp, ArrowDown, CheckCircle, X, Settings, ArrowLeft } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { fetchPrograms, fetchLibrary, saveFullProgram, updateProgram, getMediaType, programLiveProductCount } from '../api';
import './program-builder.css';
import HelpButton from '../components/HelpButton';
import { useNavigate } from 'react-router-dom';

function MediaPlayer({ url }) {
  if (!url) return null;
  const isImg = url.toLowerCase().includes('.png') || url.toLowerCase().includes('.jpg') || url.toLowerCase().includes('.jpeg');
  const mediaType = getMediaType(url);
  
  return (
    <div style={{ marginTop: '10px' }}>
      {isImg ? (
        <img src={url} alt="Program Media" style={{ width: '100%', maxHeight: '400px', objectFit: 'contain', borderRadius: '4px' }} />
      ) : mediaType === 'video' ? (
        <video controls preload="metadata" controlsList="nodownload" style={{ width: '100%', borderRadius: '4px' }}>
          <source src={url} type="video/mp4" />
        </video>
      ) : (
        <audio src={url} controls preload="metadata" style={{ width: '100%' }} />
      )}
    </div>
  );
}


const DEFAULT_ADVANCED = {
  execution: 'bilateral', 
  setType: 'standard',    
  metrics: { weight: true, time: false, distance: false },
  targets: { weight: '', time: '', distance: '' }
};

export default function ProgramBuilder() {
  const { userEmail: coachEmail, isLoading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [programs, setPrograms] = useState([]);
  const [library, setLibrary] = useState([]);
  const [toast, setToast] = useState(null);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState([]);
  
  const [form, setForm] = useState({ name: '', category: 'Gym Workout', notes: '', phase: 'Warm Up', exercise: '', sets: '', reps: '', intensity: '', tempo: '', rest: '', privacyLevel: 'PRIVATE' });
  const [advanced, setAdvanced] = useState(DEFAULT_ADVANCED);
  const [showAdvanced, setShowAdvanced] = useState(false);
  
  const [showExDropdown, setShowExDropdown] = useState(false);

  // Searchable dropdown state for "Load Existing Program" — same pattern as
  // the exercise library selector above.
  const [showProgDropdown, setShowProgDropdown] = useState(false);

  const [loadProgramName, setLoadProgramName] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [showMediaInput, setShowMediaInput] = useState(false);
  const [mediaInputDraft, setMediaInputDraft] = useState('');

  // ===== EXERCISE EDIT MODE (right-click / long-press on a draft card) =====
  // While editing, the "Add Movement" form is hijacked as the editor: every
  // variable is populated from the selected draft card, the exercise selector
  // is locked (same exercise, same position — only variables change), and the
  // "Add to Draft" button becomes "Update Exercise" which splices the change
  // back into the draft at the exact index it came from.
  const [editingIndex, setEditingIndex] = useState(null);
  const [showSaveChoice, setShowSaveChoice] = useState(false);
  const [saveChoiceName, setSaveChoiceName] = useState('');
  const [saveChoiceError, setSaveChoiceError] = useState('');
  const editPressTimer = useRef(null);
  const suppressClickRef = useRef(false);
  
  const draftRef = useRef(null);
  const setsInputRef = useRef(null);
  const prevDraftLengthRef = useRef(0);
  const lastMovedIndexRef = useRef(null);

  useEffect(() => { loadData(); }, []);
  useEffect(() => {
    if (!draftRef.current) { prevDraftLengthRef.current = draft.length; return; }
    if (lastMovedIndexRef.current !== null) {
      // A move just happened: keep the moved exercise in view instead of jumping.
      const card = draftRef.current.querySelector(`[data-draft-index="${lastMovedIndexRef.current}"]`);
      lastMovedIndexRef.current = null;
      if (card) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } else if (draft.length > prevDraftLengthRef.current) {
      // Only auto-scroll to the bottom when an exercise was added.
      draftRef.current.scrollTo({ top: draftRef.current.scrollHeight, behavior: 'smooth' });
    }
    prevDraftLengthRef.current = draft.length;
  }, [draft]);

  // ===== SUPERSET BRACKET POSITIONING =====
  // Each superset bracket must span from the vertical center of the card
  // above down to the vertical center of the supersetted card itself. Pure
  // CSS can't reach the *previous* card's center (card heights differ), so
  // we measure the sibling cards after every draft change and position the
  // bracket via inline styles (these override the CSS fallback offsets).
  useEffect(() => {
    const list = draftRef.current;
    if (!list) return;
    list.querySelectorAll('.superset-bracket').forEach(el => {
      const card = el.closest('.pb-draft-card');
      const prev = card ? card.previousElementSibling : null;
      if (!prev) return;
      const distToPrevCenter = card.offsetTop - (prev.offsetTop + prev.offsetHeight / 2);
      el.style.top = `-${distToPrevCenter}px`;
      el.style.bottom = `${card.offsetHeight / 2}px`;
    });
  }, [draft, editingIndex]);

  async function loadData() {
    const cached = localStorage.getItem('fp_builder_data_v3');
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        setPrograms(parsed.programs || []);
        setLibrary(parsed.library || []);
        setLoading(false);
        refreshData();
        return;
      } catch {}
    }

    let attempts = 0;
    let success = false;

    while (attempts < 3 && !success) {
      try {
        const [progRes, libRes] = await Promise.all([ fetchPrograms(), fetchLibrary() ]);
        if (progRes.error) throw new Error(progRes.error); 
        
        setPrograms(progRes.programs || []);
        setLibrary(libRes.library || []);
        setLoading(false);
        setError(null);
        success = true;
        
        localStorage.setItem('fp_builder_data_v3', JSON.stringify({
          programs: progRes.programs,
          library: libRes.library,
          cachedAt: new Date().toISOString()
        }));
      } catch {
        attempts++;
        if (attempts >= 3) {
          setError('Database connection is weak right now. Please refresh the page.');
          setLoading(false);
        } else {
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      }
    }
  }

  async function refreshData() {
    try {
      const [progRes, libRes] = await Promise.all([ fetchPrograms(), fetchLibrary() ]);
      if (!progRes.error && !libRes.error) {
        setPrograms(progRes.programs || []);
        setLibrary(libRes.library || []);
        localStorage.setItem('fp_builder_data_v3', JSON.stringify({
          programs: progRes.programs, library: libRes.library, cachedAt: new Date().toISOString()
        }));
      }
    } catch {}
  }

  const exerciseList = useMemo(() => {
    if (!library.length) return [];
    const names = library.slice(1)
      .filter(row => {
        const owner = String(row[5] || '').trim();
        if (!owner) return true; 
        if (!coachEmail) return false; 
        return owner.toLowerCase() === coachEmail.toLowerCase(); 
      })
      .map(r => String(r[0] || '').trim())
      .filter(Boolean);
    return [...new Set(names)].sort();
  }, [library, coachEmail]);

  const filteredExercises = useMemo(() => {
    if (!form.exercise.trim()) return exerciseList.slice(0, 50);
    // Word-start matching: every query token must be the PREFIX of some word
    // in the exercise name. Both sides tokenize on non-alphanumerics (so a
    // "push-up" query still matches "Push Up", and ".v"-suffixed names keep
    // the suffix in their selectable name — matching never alters names).
    // This replaces raw substring matching, which let "back row" hit names
    // like "Back Squat Na-rrow Stance" ("rrow" contains "row").
    const tokens = form.exercise.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return exerciseList.filter(ex => {
      const words = ex.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      return tokens.every(t => words.some(w => w.startsWith(t)));
    }).slice(0, 50);
  }, [form.exercise, exerciseList]);

  const uniqueProgramNames = useMemo(() => {
    if (!programs.length) return [];
    const names = programs.slice(1).filter(row => {
      const owner = String(row[11] || '').trim();
      return owner === coachEmail;
    }).map(r => String(r[0] || '').trim()).filter(Boolean);
    return [...new Set(names)].sort();
  }, [programs, coachEmail]);

  // Same search behavior as the exercise library selector: multi-token,
  // case-insensitive word-start "matches all" matching, capped at 50 results
  // so the dropdown stays navigable even when the program library grows large.
  const filteredProgramNames = useMemo(() => {
    if (!loadProgramName.trim()) return uniqueProgramNames.slice(0, 50);
    const tokens = loadProgramName.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return uniqueProgramNames.filter(p => {
      const words = p.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      return tokens.every(t => words.some(w => w.startsWith(t)));
    }).slice(0, 50);
  }, [loadProgramName, uniqueProgramNames]);

  function showToast(message, isError = false) {
    setToast({ message, isError });
    setTimeout(() => setToast(null), 3500);
  }

  function handleAdvancedMetricToggle(metric) {
    setAdvanced(prev => {
      const isNowEnabled = !prev.metrics[metric];
      // When a metric is unchecked, also clear its stale target value so it
      // doesn't leak into the next exercise (or the saved program).
      const nextTargets = isNowEnabled
        ? prev.targets
        : { ...prev.targets, [metric]: '' };
      return {
        ...prev,
        metrics: { ...prev.metrics, [metric]: !prev.metrics[metric] },
        targets: nextTargets
      };
    });
  }

  function addDraftExercise() {
    if (!form.exercise) { showToast('Please select an exercise.', true); return; }
    if (!form.sets) { showToast('Sets are required.', true); return; }
    if (!form.reps && !advanced.metrics.time && !advanced.metrics.distance) { 
      showToast('Enter Reps or select Time/Distance in Advanced Options.', true); return; 
    }
    
    // Strip target values for metrics that are not enabled, so stale values
    // (e.g. a Time target left over from the previous exercise) never get
    // cloned into this draft item or saved into the program.
    const advMetrics = advanced.metrics || {};
    const advTargets = advanced.targets || {};
    const sanitizedAdvanced = {
      ...advanced,
      targets: {
        weight: advMetrics.weight ? advTargets.weight : '',
        time: advMetrics.time ? advTargets.time : '',
        distance: advMetrics.distance ? advTargets.distance : ''
      }
    };

    const item = {
      phase: form.phase, exercise: form.exercise, sets: form.sets,
      reps: form.reps, intensity: form.intensity, tempo: form.tempo, rest: form.rest,
      advanced: JSON.parse(JSON.stringify(sanitizedAdvanced))
    };

    // EDIT MODE: the same exercise keeps its exact position — only the
    // variables change. Splice the edited values back into the draft card
    // the edit was opened from.
    if (editingIndex !== null && editingIndex >= 0 && editingIndex < draft.length) {
      const newDraft = [...draft];
      newDraft[editingIndex] = item;
      setDraft(newDraft);
      setEditingIndex(null);
      lastMovedIndexRef.current = editingIndex; // keep the edited card in view
      showToast('Exercise updated!');
      return;
    }
    setEditingIndex(null);

    setDraft([...draft, item]);
    showToast('Added! Settings kept for next exercise.');
  }

  function moveItem(i, dir) {
    const newDraft = [...draft];
    const j = i + dir;
    if (j < 0 || j >= newDraft.length) return;
    [newDraft[i], newDraft[j]] = [newDraft[j], newDraft[i]];
    lastMovedIndexRef.current = j;
    // If the card being edited is moved, the edit target follows the card.
    if (editingIndex === i) setEditingIndex(j);
    else if (editingIndex === j) setEditingIndex(i);
    setDraft(newDraft);
  }

  function deleteItem(i) {
    if (editingIndex === i) cancelEdit();
    else if (editingIndex !== null && editingIndex > i) setEditingIndex(editingIndex - 1);
    setDraft(draft.filter((_, idx) => idx !== i));
  }

  // ===== EXERCISE EDIT MODE HANDLERS =====
  // Right-click (desktop) or long-press ~500ms (mobile) on a draft card
  // hijacks the Add Movement form as the editor — same methodology as the
  // schedule pages' discreet session edit.
  function openEditExercise(i) {
    const item = draft[i];
    if (!item) return;
    suppressClickRef.current = true; // eat the click that trails the gesture
    setEditingIndex(i);
    setForm(f => ({
      ...f,
      phase: item.phase || 'Work Block',
      exercise: item.exercise || '',
      sets: item.sets || '',
      reps: item.reps || '',
      intensity: item.intensity || '',
      tempo: item.tempo || '',
      rest: item.rest || ''
    }));
    setAdvanced(JSON.parse(JSON.stringify(item.advanced || DEFAULT_ADVANCED)));
    setShowAdvanced(true);
    // Scroll the form into view so the coach sees the populated editor.
    setTimeout(() => {
      document.querySelector('.pb-left')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }, 50);
  }

  // LEFT-CLICK REUSE: populate the Add Movement form from a draft card
  // WITHOUT arming edit mode — the button stays "Add to Draft", so pressing
  // it appends this as an additional exercise at the end of the draft.
  // (Right-click / long-press still opens the in-place editor instead.)
  // No index is stored: nothing to keep in sync if the card is moved/deleted.
  function copyCardToForm(i) {
    const item = draft[i];
    if (!item) return;
    setForm(f => ({
      ...f,
      phase: item.phase || 'Work Block',
      exercise: item.exercise || '',
      sets: item.sets || '',
      reps: item.reps || '',
      intensity: item.intensity || '',
      tempo: item.tempo || '',
      rest: item.rest || ''
    }));
    setAdvanced(JSON.parse(JSON.stringify(item.advanced || DEFAULT_ADVANCED)));
    setShowAdvanced(true);
    showToast(`${item.exercise} loaded — "Add to Draft" adds it as a new exercise.`);
  }

  function beginEditPress(i) {
    suppressClickRef.current = false;
    clearTimeout(editPressTimer.current);
    editPressTimer.current = setTimeout(() => openEditExercise(i), 500);
  }
  function cancelEditPress() { clearTimeout(editPressTimer.current); }

  function cancelEdit() {
    setEditingIndex(null);
    setAdvanced(DEFAULT_ADVANCED);
    setShowAdvanced(false);
    setForm(f => ({ ...f, phase: 'Warm Up', exercise: '', sets: '', reps: '', intensity: '', tempo: '', rest: '' }));
    showToast('Edit cancelled.');
  }

  function editClickGuard() {
    if (suppressClickRef.current) { suppressClickRef.current = false; return true; }
    return false;
  }

  async function handleSaveProgram() {
    if (!form.name) { showToast('Program Name is required.', true); return; }
    if (draft.length === 0) { showToast('Draft is empty. Add movements first.', true); return; }
    // A loaded program saved under its original name offers a choice:
    // edit in place (keep the name) or save as a new program.
    if (loadProgramName && loadProgramName === form.name) {
      setSaveChoiceName('');
      setSaveChoiceError('');
      setShowSaveChoice(true);
      return;
    }
    await performSave(form.name);
  }

  async function performSave(finalName) {
    // v1.13.0: editing a program that live shop products reference affects
    // every athlete mid-plan immediately — warn once, then let the coach decide.
    if (loadProgramName && loadProgramName === finalName) {
      try {
        const cntRes = await programLiveProductCount(loadProgramName);
        if (cntRes.count > 0 && !window.confirm(
          `This program is part of ${cntRes.count} live product${cntRes.count === 1 ? '' : 's'} with active purchases. Changes will affect existing athletes mid-plan. Continue?`
        )) return;
      } catch { /* the warning is best-effort — never block saving on it */ }
    }
    setSaving(true);
    
    const rows = draft.map(i => [
      finalName, form.category, i.phase, i.exercise, i.sets, i.reps, 
      i.intensity, i.tempo, i.rest, form.notes, form.privacyLevel, coachEmail, mediaUrl,
      JSON.stringify(i.advanced || DEFAULT_ADVANCED)
    ]);
    
    try {
      let res;
      if (loadProgramName && loadProgramName !== finalName) {
        if (uniqueProgramNames.includes(finalName)) { res = await updateProgram(finalName, rows); } 
        else { res = await saveFullProgram(rows); }
      } else {
        if (uniqueProgramNames.includes(finalName)) { res = await updateProgram(finalName, rows); } 
        else { res = await saveFullProgram(rows); }
      }

      if (res.status === 'Success') {
        localStorage.removeItem('fp_program_data');
        localStorage.removeItem('fp_builder_data_v3');

        showToast(loadProgramName && loadProgramName !== finalName ? 'Saved as new program!' : 'Program saved!');
        // Non-fatal issues from the save (e.g. corrupt advanced settings
        // ignored) surface here so nothing is lost silently.
        if (res.warnings && res.warnings.length > 0) {
          showToast(res.warnings.join('; '), true);
        }
        setDraft([]);
        setEditingIndex(null);
        // Full program save resets the ENTIRE builder back to its original
        // state: program details (name/category/notes/privacy) AND the
        // Add Movement block (phase/exercise/sets/reps/intensity/tempo/rest).
        // ("Keep values between adds" during draft building is unaffected —
        // only a successful program save wipes the exercise fields.)
        setForm(f => ({
          ...f,
          name: '', category: 'Gym Workout', notes: '', privacyLevel: 'PRIVATE',
          phase: 'Warm Up', exercise: '', sets: '', reps: '', intensity: '', tempo: '', rest: ''
        }));
        setLoadProgramName('');
        setMediaUrl('');
        setAdvanced(DEFAULT_ADVANCED);
        setShowAdvanced(false);
        
        await new Promise(resolve => setTimeout(resolve, 1500));
        await refreshData();
      } else {
        showToast(res.message || 'Save failed', true);
      }
    } catch { 
      showToast('Network error', true); 
    }
    setSaving(false);
  }

  // Save-choice modal actions: edit in place (keep the name) or save as new.
  function handleSaveChoiceEditInPlace() {
    setShowSaveChoice(false);
    performSave(form.name);
  }
  function handleSaveChoiceConfirmNew() {
    const name = saveChoiceName.trim();
    if (!name) { setSaveChoiceError('Enter a name for the new program.'); return; }
    if (name === loadProgramName) { setSaveChoiceError('That is the original name — pick a different one, or choose "Edit in place".'); return; }
    setShowSaveChoice(false);
    setForm(f => ({ ...f, name }));
    performSave(name);
  }

  function handleLoadExisting() {
    if (!loadProgramName) { showToast('Select a program to edit.', true); return; }
    setEditingIndex(null);
    const programRows = programs.slice(1).filter(row => {
      const name = String(row[0] || '').trim();
      const owner = String(row[11] || '').trim();
      return name === loadProgramName && owner === coachEmail;
    });
    if (programRows.length === 0) { showToast('Program not found or not owned by you.', true); return; }
    
    const loadedDraft = programRows.map(row => {
      let loadedAdvanced = DEFAULT_ADVANCED;
      try {
        if (row.length > 13 && row[13]) { loadedAdvanced = JSON.parse(String(row[13])); }
      } catch {}

      return {
        phase: String(row[2] || 'Work Block').trim(),
        exercise: String(row[3] || '').trim(),
        sets: String(row[4] || '1').trim(),
        reps: String(row[5] || '1').trim(),
        intensity: String(row[6] || '').trim(),
        tempo: String(row[7] || '').trim(),
        rest: String(row[8] || '').trim(),
        advanced: loadedAdvanced
      };
    });

    const firstRow = programRows[0];
    const loadedMediaUrl = (firstRow.length > 12 && String(firstRow[12]).trim()) ? String(firstRow[12]).trim() : '';
    
    setForm(f => ({
      ...f,
      name: String(firstRow[0] || '').trim(),
      category: String(firstRow[1] || '').trim(),
      notes: String(firstRow[9] || '').trim(),
      privacyLevel: String(firstRow[10] || 'PRIVATE').trim().toUpperCase() || 'PRIVATE'
    }));
    setDraft(loadedDraft);
    setMediaUrl(loadedMediaUrl);
    showToast(`Loaded "${loadProgramName}". Change the name to "Save As" a new program, or keep the name to edit.`);
  }

  const phaseColors = { 'Warm Up': '#fd7e14', 'Work Block': '#22c55e', 'Cool Down': '#ef4444' };

  if (authLoading) return <div className="pb-placeholder">Loading...</div>;
  if (!coachEmail) return <div className="pb-placeholder">Please log in.</div>;

  return (
    <div className="pb-wrapper">
      <style>{`
        .advanced-drawer {
          background-color: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 8px;
          padding: 16px;
          margin-top: 12px;
          box-shadow: inset 0 2px 4px rgba(0,0,0,0.02);
        }
        .uni-dot {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          background-color: #334155;
          color: white;
          font-weight: 800;
          font-size: 10px;
          width: 20px;
          height: 20px;
          border-radius: 50%;
          margin-left: 8px;
          vertical-align: middle;
        }
        .superset-bracket {
          position: absolute;
          left: -12px;
          top: -10px;
          bottom: -10px;
          width: 8px;
          border-left: 3px solid #008ed3;
          border-top: 3px solid #008ed3;
          border-bottom: 3px solid #008ed3;
          border-radius: 4px 0 0 4px;
        }
        .pb-custom-dropdown {
          position: absolute; top: 100%; left: 0; right: 0; z-index: 1000;
          background-color: #fff; border: 1px solid #cbd5e1; border-radius: 8px;
          max-height: 250px; overflow-y: auto; list-style: none; padding: 0; margin: 4px 0 0 0;
          box-shadow: 0 4px 12px rgba(0,0,0,0.1);
        }
        .pb-custom-dropdown li {
          padding: 10px 12px; cursor: pointer; border-bottom: 1px solid #f1f5f9; color: #0f172a;
        }
        .pb-custom-dropdown li:hover { background-color: #f8fafc; }
      `}</style>

      {/* NEW HEADER */}
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: '20px', marginTop: '16px' }}>
        <button onClick={() => navigate(-1)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#008ed3', padding: 0, display: 'flex', marginRight: '12px' }}>
          <ArrowLeft size={28} />
        </button>
        <h2 style={{ fontSize: '24px', color: '#0f172a', fontWeight: '700', margin: 0, fontFamily: 'system-ui, -apple-system, sans-serif' }}>
          Program Builder
        </h2>
      </div>
      
      {error && <p style={{ color: '#dc3545', marginBottom: '16px', fontWeight: 'bold' }}>{error}</p>}
      
      <div className="pb-panel-container">
        <div className="pb-left">
          
          <div className="pb-load-section">
            <label className="pb-label">Load Existing Program (Your Own):</label>
            <div className="pb-load-row">
              <div style={{ position: 'relative' }}>
                {/* Searchable program selector — mirrors the "Select Exercise
                    from Library" field: focus clears and shows the list,
                    typing filters it (multi-token, case-insensitive), and
                    picking an item fills the exact program name. The Load
                    button still validates via handleLoadExisting, so
                    free-typed text that matches nothing errors gracefully. */}
                <input
                  className="pb-input"
                  value={loadProgramName}
                  disabled={loading}
                  onFocus={() => { if (loading) return; setLoadProgramName(''); setShowProgDropdown(true); }}
                  onBlur={() => setShowProgDropdown(false)}
                  onChange={e => {
                    if (loading) return;
                    setLoadProgramName(e.target.value);
                    setShowProgDropdown(true);
                  }}
                  autoComplete="off"
                  placeholder={loading ? 'Loading your programs...' : 'Type to search programs...'}
                />
                {showProgDropdown && !loading && (
                  <ul className="pb-custom-dropdown">
                    {filteredProgramNames.length === 0 ? (
                      <li style={{ padding: '10px 12px', color: '#64748b' }}>No matches found</li>
                    ) : (
                      filteredProgramNames.map(p => (
                        <li
                          key={p}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setLoadProgramName(p);
                            setShowProgDropdown(false);
                          }}
                        >
                          {p}
                        </li>
                      ))
                    )}
                  </ul>
                )}
              </div>
              <button className="pb-load-btn" onClick={handleLoadExisting} disabled={loading}>Load</button>
            </div>
          </div>

          <h3 className="pb-section-title">1. Categorize and Name</h3>
          <div className="pb-field-row">
            <div style={{ flex: 2 }}>
              <label className="pb-label">Program Name (Required):</label>
              <input className="pb-input" value={form.name} onChange={e => setForm({...form, name: e.target.value})} placeholder="e.g. Push Workout A" />
            </div>

           <div style={{ flex: 1 }}>
              <label className="pb-label">Category:</label>
              <select className="pb-input" value={form.category} onChange={e => setForm({...form, category: e.target.value})}>
                {['Gym Workout', 'Field Session', 'Competition', 'Conditioning', 'Rehabilitation', 'Recovery', 'Speed / Agility', 'Prehabilitation', 'Other'].map(t => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
          </div>
          
          <div className="pb-field-group">
            <div className="pb-label-row">
              <label className="pb-label">Coach's Notes (Optional):</label>
              <button type="button" className={`pb-media-inline-btn${mediaUrl ? ' has-media' : ''}`} onClick={() => { setMediaInputDraft(mediaUrl); setShowMediaInput(true); }}>
                {mediaUrl ? '✓ Media' : '+ Media'}
              </button>
            </div>
            <textarea className="pb-textarea" value={form.notes} onChange={e => setForm({...form, notes: e.target.value})} placeholder="e.g. Focus on tempo today." />
            {mediaUrl && (
              <div className="pb-media-preview">
                <span className="pb-media-label">MEDIA LINKED:</span>
                <MediaPlayer url={mediaUrl} compact />
              </div>
            )}
          </div>

          <div className="pb-field-group">
            <label className="pb-label">Visibility:</label>
            <select className="pb-select" value={form.privacyLevel} onChange={e => setForm({...form, privacyLevel: e.target.value})}>
              <option value="PRIVATE">Private (only you can see)</option>
              <option value="PUBLIC">Public (all coaches can use as template)</option>
            </select>
          </div>

          <h3 className="pb-section-title">{editingIndex !== null ? '2. Edit Movement' : '2. Add Movement'}</h3>
          {editingIndex !== null && (
            <div className="pb-edit-banner">
              <span className="pb-edit-banner-text">Editing: {draft[editingIndex]?.exercise}</span>
              <button type="button" className="pb-edit-cancel" onClick={cancelEdit}>Cancel Edit</button>
            </div>
          )}
          <div className="pb-field-group">
            <label className="pb-label">Training Phase:</label>
            <select className="pb-select" value={form.phase} onChange={e => setForm({...form, phase: e.target.value})}>
              <option value="Warm Up">Warm Up</option>
              <option value="Work Block">Work Block</option>
              <option value="Cool Down">Cool Down</option>
            </select>
          </div>
          
          <div className="pb-field-group" style={{ position: 'relative' }}>
            <label className="pb-label">Select Exercise from Library:{editingIndex !== null && <span className="pb-edit-locked-label"> (locked while editing — same exercise, same position)</span>}</label>
            <input
              className="pb-input"
              value={form.exercise}
              disabled={editingIndex !== null}
              style={editingIndex !== null ? { background: '#f1f5f9', cursor: 'not-allowed' } : undefined}
              onFocus={() => { if (editingIndex !== null) return; setForm({...form, exercise: ''}); setShowExDropdown(true); }}
              onBlur={() => setShowExDropdown(false)}
              onChange={e => {
                if (editingIndex !== null) return;
                setForm({...form, exercise: e.target.value});
                setShowExDropdown(true);
              }}
              autoComplete="off"
              placeholder={loading ? "Loading exercise library..." : "Type to search exercises..."}
            />
            {showExDropdown && (
              <ul className="pb-custom-dropdown">
                {filteredExercises.length === 0 ? (
                  <li style={{ padding: '10px 12px', color: '#64748b' }}>No matches found</li>
                ) : (
                  filteredExercises.map(ex => (
                    <li 
                      key={ex} 
                      onMouseDown={(e) => {
                        e.preventDefault(); 
                        setForm({...form, exercise: ex});
                        setShowExDropdown(false);
                        setTimeout(() => setsInputRef.current?.focus(), 10);
                      }}
                    >
                      {ex}
                    </li>
                  ))
                )}
              </ul>
            )}
          </div>
          
          <div className="pb-field-row">
            <div><label className="pb-label">Sets:</label><input ref={setsInputRef} type="number" className="pb-input" value={form.sets} onChange={e => setForm({...form, sets: e.target.value})} placeholder="e.g. 1" /></div>
            <div><label className="pb-label">Reps:</label><input className="pb-input" value={form.reps} onChange={e => setForm({...form, reps: e.target.value})} placeholder="e.g. 5" /></div>
          </div>
          <div className="pb-field-row">
            <div><label className="pb-label">% (Opt):</label><input type="number" className="pb-input" value={form.intensity} onChange={e => setForm({...form, intensity: e.target.value})} placeholder="80" /></div>
            <div><label className="pb-label">Tempo:</label><input className="pb-input" value={form.tempo} onChange={e => setForm({...form, tempo: e.target.value})} placeholder="e.g. 30X0" /></div>
            <div><label className="pb-label">Rest:</label><input className="pb-input" value={form.rest} onChange={e => setForm({...form, rest: e.target.value})} placeholder="90s" /></div>
          </div>

          <div style={{ marginTop: '12px', marginBottom: '20px' }}>
            <button 
              onClick={() => setShowAdvanced(!showAdvanced)}
              style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'none', border: 'none', color: '#64748b', fontSize: '14px', fontWeight: '600', cursor: 'pointer' }}
            >
              <Settings size={16} /> {showAdvanced ? 'Hide Advanced Options' : 'Advanced Options (Supersets, Targets, Unilateral)'}
            </button>
            
            {showAdvanced && (
              <div className="advanced-drawer">
                <div style={{ display: 'flex', gap: '16px', marginBottom: '16px' }}>
                  <div style={{ flex: 1 }}>
                    <label className="pb-label">Execution:</label>
                    <select className="pb-select" value={advanced.execution} onChange={e => setAdvanced({...advanced, execution: e.target.value})}>
                      <option value="bilateral">Bilateral (Standard)</option>
                      <option value="uni-both">Unilateral (Left & Right)</option>
                      <option value="uni-left">Unilateral (Left Only)</option>
                      <option value="uni-right">Unilateral (Right Only)</option>
                    </select>
                  </div>
                  <div style={{ flex: 1 }}>
                    <label className="pb-label">Set Type:</label>
                    <select className="pb-select" value={advanced.setType} onChange={e => setAdvanced({...advanced, setType: e.target.value})}>
                      <option value="standard">Standard Set</option>
                      <option value="superset">Superset (Links to above)</option>
                      <option value="drop">Drop Set</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="pb-label" style={{ marginBottom: '8px', display: 'block' }}>Metrics to Track (What the athlete logs):</label>
                  <div style={{ display: 'flex', gap: '16px', marginBottom: '12px' }}>
                    <label style={{ fontSize: '14px', color: '#334155' }}><input type="checkbox" checked={advanced.metrics.weight} onChange={() => handleAdvancedMetricToggle('weight')} /> Weight (kg)</label>
                    <label style={{ fontSize: '14px', color: '#334155' }}><input type="checkbox" checked={advanced.metrics.time} onChange={() => handleAdvancedMetricToggle('time')} /> Time</label>
                    <label style={{ fontSize: '14px', color: '#334155' }}><input type="checkbox" checked={advanced.metrics.distance} onChange={() => handleAdvancedMetricToggle('distance')} /> Distance</label>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                  {advanced.metrics.weight && (
                    <div style={{ flex: 1, minWidth: '120px' }}>
                      <label className="pb-label">Target Weight (e.g. "50kg"):</label>
                      <input className="pb-input" value={advanced.targets.weight} onChange={e => setAdvanced({...advanced, targets: {...advanced.targets, weight: e.target.value}})} placeholder="50kg" />
                    </div>
                  )}
                  {advanced.metrics.time && (
                    <div style={{ flex: 1, minWidth: '120px' }}>
                      <label className="pb-label">Target Time (e.g. "10s"):</label>
                      <input className="pb-input" value={advanced.targets.time} onChange={e => setAdvanced({...advanced, targets: {...advanced.targets, time: e.target.value}})} placeholder="10s" />
                    </div>
                  )}
                  {advanced.metrics.distance && (
                    <div style={{ flex: 1, minWidth: '120px' }}>
                      <label className="pb-label">Target Distance (e.g. "500m"):</label>
                      <input className="pb-input" value={advanced.targets.distance} onChange={e => setAdvanced({...advanced, targets: {...advanced.targets, distance: e.target.value}})} placeholder="500m" />
                    </div>
                  )}
                </div>

              </div>
            )}
          </div>

          <button className="pb-add-btn" onClick={addDraftExercise}>
            <Plus size={16} /> {editingIndex !== null ? 'Update Exercise' : 'Add to Draft'}
          </button>
        </div>
        
        <div className="pb-right">
          <h3 className="pb-section-title" style={{ textAlign: 'center', textTransform: 'uppercase', color: '#495057' }}>Live Draft View</h3>
           <div className="pb-draft-list" ref={draftRef} style={{ maxHeight: '600px', overflowY: 'auto', paddingLeft: '16px' }}>
            {draft.length === 0 ? (
              <p className="pb-draft-empty">Draft is empty.</p>
            ) : draft.map((item, i) => (
              <div
                key={i}
                data-draft-index={i}
                className={`pb-draft-card${editingIndex === i ? ' pb-editing-card' : ''}`}
                style={{ position: 'relative' }}
                title={`${item.exercise} — left-click: load into form · right-click (or long-press): edit`}
                onContextMenu={(e) => { e.preventDefault(); openEditExercise(i); }}
                onTouchStart={() => beginEditPress(i)}
                onTouchEnd={cancelEditPress}
                onTouchMove={cancelEditPress}
                onClick={() => { if (editClickGuard()) return; if (editingIndex !== null) return; copyCardToForm(i); }}
              >
                
                {/* Nothing above the first card to link to, so no bracket there. */}
                {i > 0 && item.advanced?.setType === 'superset' && <div className="superset-bracket" title="Superset"></div>}

                <div className="pb-draft-info">
                  <div style={{ display: 'flex', alignItems: 'center', marginBottom: '4px' }}>
                    <span className="pb-phase-tag" style={{ background: phaseColors[item.phase] || '#008ed3', marginBottom: 0, marginRight: '8px' }}>{item.phase}</span>
                    
                    {item.advanced?.execution === 'uni-both' && <span className="uni-dot" title="Unilateral">U</span>}
                    {item.advanced?.execution === 'uni-left' && <span className="uni-dot" title="Left Only">L</span>}
                    {item.advanced?.execution === 'uni-right' && <span className="uni-dot" title="Right Only">R</span>}
                  </div>

                  <h4 className="pb-draft-name" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    {item.advanced?.setType === 'superset' && <span title="Superset">🔗</span>}
                    {item.exercise}
                    {item.advanced?.setType === 'drop' && (
                      <span title="Drop Set" style={{ display: 'inline-flex', alignItems: 'center', marginLeft: '4px' }}>
                        <img src="/drop-set-icon.png" alt="Drop Set" style={{ width: '20px', height: '20px' }} onError={(e) => { e.target.style.display='none'; e.target.insertAdjacentText('afterend', 'Drop Set'); }} />
                      </span>
                    )}
                  </h4>
                  
                  <p className="pb-draft-detail">
                    {item.sets} Sets | {item.reps} Reps
                    {item.intensity ? ` | ${item.intensity}%` : ''}
                    {item.tempo ? ` | Tempo: ${item.tempo}` : ''}
                    {item.rest ? ` | Rest: ${item.rest}` : ''}
                  </p>
                  
                  {(item.advanced?.metrics?.weight && item.advanced?.targets?.weight) || (item.advanced?.metrics?.time && item.advanced?.targets?.time) || (item.advanced?.metrics?.distance && item.advanced?.targets?.distance) ? (
                    <p style={{ fontSize: '12px', color: '#0ea5e9', fontWeight: '600', margin: '4px 0 0 0' }}>
                      Targets:
                      {item.advanced.metrics.weight && item.advanced.targets.weight && ` 🏋️ ${item.advanced.targets.weight}`}
                      {item.advanced.metrics.time && item.advanced.targets.time && ` ⏱️ ${item.advanced.targets.time}`}
                      {item.advanced.metrics.distance && item.advanced.targets.distance && ` 📏 ${item.advanced.targets.distance}`}
                    </p>
                  ) : null}

                </div>
                <div className="pb-draft-controls">
                  <div className="pb-draft-btn-row">
                    <button className="pb-move-btn" onClick={() => moveItem(i, -1)} title="Move up"><ArrowUp size={12} /></button>
                    <button className="pb-move-btn" onClick={() => moveItem(i, 1)} title="Move down"><ArrowDown size={12} /></button>
                  </div>
                  <button className="pb-delete-btn" onClick={() => deleteItem(i)}>DELETE</button>
                </div>
              </div>
            ))}
          </div>
          <hr style={{ border: 0, borderTop: '1px solid #ccc', margin: '20px 0' }} />
          <button className="pb-save-btn" onClick={handleSaveProgram} disabled={saving}>
            <Save size={18} /> {saving ? 'Saving...' : 'Save Entire Program'}
          </button>
        </div>
      </div>

      {showMediaInput && (
        <div className="pb-media-modal-overlay" onClick={() => setShowMediaInput(false)}>
          <div className="pb-media-modal" onClick={e => e.stopPropagation()}>
            <h4>{mediaUrl ? 'Edit Media Link' : 'Add Media Link'}</h4>
            <input type="url" className="pb-media-input" placeholder="Paste video or audio file URL" value={mediaInputDraft} onChange={(e) => setMediaInputDraft(e.target.value)} />
            <div className="pb-media-input-actions">
              <button type="button" className="pb-media-save-btn" onClick={() => { setMediaUrl(mediaInputDraft.trim()); setShowMediaInput(false); }}>Set Link</button>
              {mediaUrl && <button type="button" className="pb-media-remove-btn" onClick={() => { setMediaUrl(''); setMediaInputDraft(''); setShowMediaInput(false); }}>Remove</button>}
              <button type="button" className="pb-media-cancel-btn" onClick={() => setShowMediaInput(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      {showSaveChoice && (
        <div className="pb-media-modal-overlay" onClick={() => setShowSaveChoice(false)}>
          <div className="pb-media-modal pb-save-choice-modal" onClick={e => e.stopPropagation()}>
            <h4>Save "{form.name}"</h4>
            <p className="pb-save-choice-text">
              You have edited this loaded program. How would you like to save it?
            </p>
            <button type="button" className="pb-save-choice-btn" onClick={handleSaveChoiceEditInPlace}>
              Edit "{loadProgramName}" in place
              <span className="pb-save-choice-hint">Keeps the same name and updates the existing program</span>
            </button>
            <button type="button" className="pb-save-choice-btn" onClick={() => setSaveChoiceName(loadProgramName ? loadProgramName + ' (Edited)' : '')}>
              Save as a new program
              <span className="pb-save-choice-hint">Create a copy under a new name — the original stays untouched</span>
            </button>
            {saveChoiceName !== '' && saveChoiceName !== null && (
              <div className="pb-save-choice-newname">
                <label className="pb-label">New Program Name:</label>
                <input
                  className="pb-input"
                  value={saveChoiceName}
                  onChange={e => { setSaveChoiceName(e.target.value); setSaveChoiceError(''); }}
                  placeholder="e.g. Off-Season Block v2"
                  autoFocus
                />
                {saveChoiceError && <p className="pb-save-choice-error">{saveChoiceError}</p>}
                <button type="button" className="pb-save-choice-confirm" onClick={handleSaveChoiceConfirmNew} disabled={saving}>
                  {saving ? 'Saving...' : 'Save New Program'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      <HelpButton pageName="Program Builder" position="bottom-right" />
      <HelpButton pageName="Program Builder" position="bottom-right" />
      {toast && (
        <div className={`pb-toast ${toast.isError ? 'error' : ''}`}>
          {toast.isError ? <X size={16} /> : <CheckCircle size={16} />}
          {toast.message}
        </div>
      )}
    </div>
  );
}
