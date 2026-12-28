import { useState, useEffect, useMemo } from 'react';
import { Search, Trash2, UserPlus, CheckCircle, X, Layers, Dumbbell, Activity, Lock, Globe, ArrowLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import HelpButton from '../components/HelpButton';
import { fetchPrograms, fetchAthletes, deleteProgram, assignProgramBulk, fetchVisibleAssignments, archiveAssignments, isShopAdmin } from '../api';
import './program-library.css';

// ==========================================
// ADMIN check — v1.11.3: server-side via the is_shop_admin() RPC (the same
// authority Manage Shop uses). The admin's email no longer exists in the
// client bundle.
// ==========================================

// v1.15.0: translate the known assignment-failure causes into the action
// that fixes them; anything else passes through verbatim so no error is
// ever a dead-end "Assignment failed" again.
function explainAssignError(message) {
  const raw = String(message || 'Unknown error');
  if (/row-level security/i.test(raw)) {
    return 'Assignment blocked: the selected athlete has not been approved into a team or club yet. Approve them first (Coach Hub pending signups, or Manage Shop → Teams & Signups), then assign again.';
  }
  return `Assignment failed: ${raw}`;
}

export default function ProgramLibrary() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [programData, setProgramData] = useState([]);
  const [athletesData, setAthletesData] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedProgram, setExpandedProgram] = useState(null);
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [assignAthletes, setAssignAthletes] = useState(new Set());
  const [assignPrograms, setAssignPrograms] = useState([]);
  const [athleteSearch, setAthleteSearch] = useState('');
  const [programSearch, setProgramSearch] = useState('');
  const [removeSearch, setRemoveSearch] = useState('');
  const [toast, setToast] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [privacyFilter, setPrivacyFilter] = useState('all');
  const [bulkAssigning, setBulkAssigning] = useState(false);

  // "Remove from Athletes" — a second mode inside the assign modal: archive
  // active assignment rows. The program itself is never touched. Shares the
  // SAME athlete selection (assignAthletes) as the assign mode.
  const [assignMode, setAssignMode] = useState('assign');   // 'assign' | 'remove'
  const [removeAssignments, setRemoveAssignments] = useState([]);   // active assignments of selected athletes
  const [removeSelected, setRemoveSelected] = useState(new Set());  // keys: `${athleteId}|${programId}`
  const [removeLoading, setRemoveLoading] = useState(false);
  // v1.15.2: read-only "Assignments" mode — the whole roster's active
  // assignments in one place (Assign = give, Remove = take away, View = see).
  const [viewAssignments, setViewAssignments] = useState([]);
  const [viewLoading, setViewLoading] = useState(false);
  const [viewSearch, setViewSearch] = useState('');
  const [removing, setRemoving] = useState(false);

  // v1.11.3: admin authority from the database (is_shop_admin RPC).
  const [adminCheck, setAdminCheck] = useState(false);
  useEffect(() => {
    isShopAdmin().then(res => setAdminCheck(res.isAdmin === true)).catch(() => setAdminCheck(false));
  }, []);

  const { userEmail, isLoading: authLoading } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    loadData();
  }, []);

  async function loadData() {
    const cached = localStorage.getItem('fp_library_data');
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        setProgramData(parsed.programs || []);
        setAthletesData(parsed.athletes || []);
        setLoading(false);
        refreshData(); 
        return;
      } catch {}
    }

    let attempts = 0;
    let success = false;

    while (attempts < 3 && !success) {
      try {
        const [progRes, athRes] = await Promise.all([
          fetchPrograms(),
          fetchAthletes()
        ]);
        
        if (progRes.error) throw new Error(progRes.error); 
        
        setProgramData(progRes.programs || []);
        setAthletesData(athRes.athletes || []);
        setLoading(false);
        setError(null);
        success = true;
        
        localStorage.setItem('fp_library_data', JSON.stringify({
          programs: progRes.programs || [],
          athletes: athRes.athletes || [],
          timestamp: Date.now()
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
      const [progRes, athRes] = await Promise.all([
        fetchPrograms(),
        fetchAthletes()
      ]);
      
      if (!progRes.error && !athRes.error) {
        setProgramData(progRes.programs || []);
        setAthletesData(athRes.athletes || []);
        localStorage.setItem('fp_library_data', JSON.stringify({
          programs: progRes.programs || [],
          athletes: athRes.athletes || [],
          timestamp: Date.now()
        }));
      }
    } catch {} 
  }

  const athleteOptions = useMemo(() => {
    if (!athletesData.length) return [];
    
    // FIX: Removed the "role !== 'coach'" restriction. 
    // Now it returns EVERYONE in the database so Coaches can assign programs to themselves.
    return athletesData.slice(1)
      .map((row, i) => ({ row: i + 1, name: String(row[0] || '').trim(), rawData: row }))
      .filter(a => a.name) // Only filter out blank rows
      .map(a => ({ row: a.row, name: a.name }));
  }, [athletesData]);

  // Multi-token, case-insensitive "contains all" matching — same search
  // behavior as the exercise library and program builder fields.
  const filteredAthletes = useMemo(() => {
    if (!athleteSearch.trim()) return athleteOptions;
    const tokens = athleteSearch.toLowerCase().split(/\s+/);
    return athleteOptions.filter(a => tokens.every(t => a.name.toLowerCase().includes(t)));
  }, [athleteOptions, athleteSearch]);

  const ownedProgramNames = useMemo(() => {
    if (!programData.length) return [];
    const names = programData.slice(1).filter(row => {
      const owner = String(row[11] || '').trim();
      return owner === userEmail;
    }).map(r => String(r[0] || '').trim()).filter(Boolean);
    return [...new Set(names)].sort();
  }, [programData, userEmail]);

  // Searchable "Available Programs" panel — same multi-token, case-insensitive
  // "contains all" matching as the athlete search / program builder fields.
  const filteredProgramNames = useMemo(() => {
    if (!programSearch.trim()) return ownedProgramNames;
    const tokens = programSearch.toLowerCase().split(/\s+/);
    return ownedProgramNames.filter(p => tokens.every(t => p.toLowerCase().includes(t)));
  }, [ownedProgramNames, programSearch]);

  const programs = useMemo(() => {
    if (!programData.length) return [];
    const map = {};
    programData.slice(1).forEach(row => {
      const name = String(row[0] || '').trim();
      if (!name) return;
      
      if (!map[name]) {
        map[name] = { 
          name, 
          categoryName: '', 
          exercises: new Set(), 
          workVolume: 0, 
          rows: [], 
          privacyLevel: '', 
          ownerEmail: '' 
        };
      }
      
      const cat = String(row[1] || '').trim();
      const phase = String(row[2] || '').trim() || 'Work Block';
      const ex = String(row[3] || '').trim();
      const sets = parseInt(String(row[4] || '').trim()) || 1;
      const reps = parseInt(String(row[5] || '').trim()) || 1;
      
      if (cat && !map[name].categoryName) map[name].categoryName = cat;
      if (ex) map[name].exercises.add(ex);
      
      if (phase.toLowerCase() === 'work block' || phase.toLowerCase() === 'workblock') {
        map[name].workVolume += (sets * reps);
      }
      
      map[name].rows.push(row);
      const privacy = String(row[10] || '').trim().toUpperCase();
      const owner = String(row[11] || '').trim();
      if (privacy && !map[name].privacyLevel) map[name].privacyLevel = privacy;
      if (owner && !map[name].ownerEmail) map[name].ownerEmail = owner;
    });
    return Object.values(map).sort((a, b) => a.name.localeCompare(b.name));
  }, [programData]);

  const filteredPrograms = useMemo(() => {
    let result = programs;

    if (privacyFilter === 'private') {
      result = result.filter(p => p.privacyLevel === 'PRIVATE' && p.ownerEmail === userEmail);
    } else if (privacyFilter === 'public') {
      result = result.filter(p => p.privacyLevel === 'PUBLIC');
    } else {
      result = result.filter(p => p.ownerEmail === userEmail || p.privacyLevel === 'PUBLIC' || !p.privacyLevel);
    }

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter(p => p.name.toLowerCase().includes(q));
    }

    return result;
  }, [programs, privacyFilter, userEmail, searchQuery]);

  function toggleExpand(name) {
    setExpandedProgram(expandedProgram === name ? null : name);
  }

  function showToast(message, isError = false) {
    setToast({ message, isError });
    setTimeout(() => setToast(null), 3000);
  }

  async function handleDelete(programName) {
    if (!confirm(`Delete "${programName}"? This removes all rows. This cannot be undone.`)) return;
    setDeleting(programName);
    try {
      const res = await deleteProgram(programName);
      if (res.status === 'Success') {
        showToast(`"${programName}" deleted (${res.deletedRows} rows)`);
        await loadData();
      } else {
        showToast('Delete failed', true);
      }
    } catch {
      showToast('Network error', true);
    }
    setDeleting(null);
  }

  function toggleAthlete(rowNum) {
    setAssignAthletes(prev => {
      const next = new Set(prev);
      if (next.has(rowNum)) next.delete(rowNum); else next.add(rowNum);
      return next;
    });
  }

  function selectAllFiltered() {
    setAssignAthletes(prev => {
      const next = new Set(prev);
      filteredAthletes.forEach(a => next.add(a.row));
      return next;
    });
  }

  function clearAthleteSelection() {
    setAssignAthletes(new Set());
  }

  function toggleProgram(name) {
    setAssignPrograms(prev =>
      prev.includes(name) ? prev.filter(p => p !== name) : [...prev, name]
    );
  }

  async function handleBulkAssign() {
    if (assignAthletes.size === 0) { showToast('Select at least one athlete.', true); return; }
    if (assignPrograms.length === 0) { showToast('Select at least one program.', true); return; }
    const headers = athletesData[0] || [];
    let assignCol = -1;
    for (let c = 0; c < headers.length; c++) {
      if (String(headers[c] || '').trim().toLowerCase() === 'program assignment') { assignCol = c; break; }
    }
    if (assignCol === -1) { showToast('Program Assignment column not found.', true); return; }
    const rows = Array.from(assignAthletes);
    setBulkAssigning(true);
    try {
      const res = await assignProgramBulk(rows, assignPrograms.join(', '), assignCol);
      if (res.status === 'Success') {
        showToast(`Assigned to ${res.rowsUpdated} athlete(s)`);
        setAssignModalOpen(false);
        setAssignAthletes(new Set());
        setAssignPrograms([]);
      } else if (res.rowsUpdated === 0) {
        // Success but nothing written — usually a name/selection mismatch
        // after a roster change. Tell the user exactly that.
        showToast('Assignment failed: no matching athletes were found for the selection. Refresh the page and try again.', true);
      } else {
        // v1.15.0: never swallow the real reason. The database error is in
        // res.message; translate the known one into the action that fixes it.
        showToast(explainAssignError(res.message), true);
      }
    } catch (err) {
      showToast(`Network error: ${err && err.message ? err.message : 'request failed'}`, true);
    }
    setBulkAssigning(false);
  }

  // ---- "Remove from Athletes" handlers (reverse of assign) ----
  // Shares the assign selection (assignAthletes) — same Step 1 list.
  const selectedRemoveNames = useMemo(() => {
    return [...assignAthletes]
      .map(r => athleteOptions.find(a => a.row === r))
      .filter(Boolean)
      .map(a => a.name);
  }, [assignAthletes, athleteOptions]);

  useEffect(() => {
    if (assignModalOpen && assignMode === 'remove' && selectedRemoveNames.length > 0) {
      let cancelled = false;
      (async () => {
        setRemoveLoading(true);
        const { assignments: list, error } = await fetchVisibleAssignments();
        if (cancelled) return;
        setRemoveLoading(false);
        if (error) { showToast('Could not load assignments', true); return; }
        const names = selectedRemoveNames.map(n => n.toLowerCase());
        const relevant = list.filter(a => names.includes(a.athleteName.toLowerCase()));
        setRemoveAssignments(relevant);
        // Keep only selections that still exist.
        setRemoveSelected(prev => {
          const next = new Set();
          relevant.forEach(a => {
            const key = a.athleteId + '|' + a.programId;
            if (prev.has(key)) next.add(key);
          });
          return next;
        });
      })();
      return () => { cancelled = true; };
    } else if (assignMode === 'assign') {
      // Switching back to assign mode drops stale remove checkboxes.
      setRemoveSelected(new Set());
    }
  }, [assignModalOpen, assignMode, selectedRemoveNames]);

  // v1.15.2: "Assignments" mode — fetch every active assignment the coach
  // can see (fetchVisibleAssignments covers the whole visible roster).
  useEffect(() => {
    if (assignModalOpen && assignMode === 'view') {
      let cancelled = false;
      (async () => {
        setViewLoading(true);
        const { assignments: list, error } = await fetchVisibleAssignments();
        if (cancelled) return;
        setViewLoading(false);
        if (error) { showToast('Could not load assignments', true); return; }
        setViewAssignments(list);
      })();
      return () => { cancelled = true; };
    }
  }, [assignModalOpen, assignMode]);

  function toggleRemoveSelection(a) {
    const key = a.athleteId + '|' + a.programId;
    setRemoveSelected(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  async function handleRemoveAssignments() {
    if (removeSelected.size === 0) { showToast('Select at least one program to remove.', true); return; }
    const pairs = removeAssignments
      .filter(a => removeSelected.has(a.athleteId + '|' + a.programId))
      .map(a => ({ athleteId: a.athleteId, programId: a.programId }));
    if (pairs.length === 0) { showToast('Nothing to remove.', true); return; }
    if (!confirm(`Remove ${pairs.length} program assignment(s)? The programs themselves stay in your library — this only removes them from the selected athletes.`)) return;
    setRemoving(true);
    try {
      const res = await archiveAssignments(pairs);
      if (res.status === 'Success') {
        showToast(`Removed ${res.rowsUpdated} program assignment(s) — programs untouched in your library`);
        setAssignModalOpen(false);
        setAssignAthletes(new Set());
        setRemoveSelected(new Set());
        await loadData();
      } else {
        showToast('Remove failed: ' + (res.message || 'unknown error'), true);
      }
    } catch {
      showToast('Network error', true);
    }
    setRemoving(false);
  }

  function renderPrivacyBadge(program) {
    const level = program.privacyLevel || 'PRIVATE';
    if (level === 'PUBLIC') {
      return <span className="pl-privacy-badge pl-privacy-public"><Globe size={10} /> Public</span>;
    } else if (level === 'ASSIGNED') {
      return <span className="pl-privacy-badge pl-privacy-assigned"><UserPlus size={10} /> Assigned</span>;
    } else {
      return <span className="pl-privacy-badge pl-privacy-private"><Lock size={10} /> Private</span>;
    }
  }

  function renderProgramPreview(program) {
    const phases = {};
    program.rows.forEach(row => {
      const phase = String(row[2] || '').trim() || 'Work Block';
      const name = String(row[3] || '').trim() || 'Unknown';
      if (!phases[phase]) phases[phase] = {};
      if (!phases[phase][name]) phases[phase][name] = [];
      phases[phase][name].push({
        sets: String(row[4] || '').trim() || '1',
        reps: String(row[5] || '').trim() || '1',
        intensity: String(row[6] || '').trim(),
        tempo: String(row[7] || '').trim(),
        rest: String(row[8] || '').trim()
      });
    });

    const phaseOrder = ['Warm Up', 'Work Block', 'Cool Down'];
    const sortedPhases = Object.keys(phases).sort((a, b) => {
      const ia = phaseOrder.indexOf(a);
      const ib = phaseOrder.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });

    return sortedPhases.map(phase => (
      <div key={phase} className="pl-phase-section">
        <div className={`pl-phase-title pl-phase-${phase.toLowerCase().replace(" ", "-")}`}>{phase}</div>
        {Object.entries(phases[phase]).map(([exName, sets]) => (
          <div key={exName} className="pl-exercise-row">
            <div>
              <div className="pl-ex-name">{exName}</div>
              {sets.map((s, i) => (
                <div key={i} className="pl-ex-detail">
                  {s.sets} set{s.sets !== "1" ? "s" : ""}: {s.reps} reps{s.intensity ? ` @ ${s.intensity}%` : ''}
                  {s.tempo ? ` | Tempo: ${s.tempo}` : ''}
                  {s.rest ? ` | Rest: ${s.rest}` : ''}
                </div>
              ))}
            </div>
            <div className='pl-ex-sets'>{(() => { const t = sets.reduce((sum, s) => sum + (parseInt(s.sets) || 1), 0); return t + ' set' + (t > 1 ? 's' : ''); })()}</div>
          </div>
        ))}
      </div>
    ));
  }

  const privacyTabs = [
    { id: 'all', label: 'All Programs' },
    { id: 'private', label: 'Private' },
    { id: 'public', label: 'Public' }
  ];

  if (authLoading) {
    return (
      <div className="pl-container">
        <div className="pl-body">
          <p className="pl-placeholder">Authenticating...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="pl-container">
      <div className="pl-body">
        
        {/* FIX: Perfect Native Header Spliced Right Here! */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <button onClick={() => navigate(-1)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#008ed3', padding: 0, display: 'flex', marginRight: '12px' }}>
              <ArrowLeft size={28} />
            </button>
            <h2 style={{ fontSize: '24px', color: '#0f172a', fontWeight: '700', margin: 0, fontFamily: 'system-ui, -apple-system, sans-serif' }}>
              Program Library
            </h2>
          </div>
          <button className="pl-bulk-assign-btn" onClick={() => {
            // v1.15.1: a fresh popup every time — selections already clear on
            // success; the search fields are the one value that survived
            // close/reopen, so they reset on open.
            setAssignMode('assign');
            setAthleteSearch('');
            setProgramSearch('');
            setRemoveSearch('');
            setViewSearch('');
            setAssignModalOpen(true);
          }}>
            <UserPlus size={16} /> Assign
          </button>
        </div>

        <div className="pl-privacy-tabs">
          {privacyTabs.map(tab => (
            <button
              key={tab.id}
              className={`pl-privacy-tab ${privacyFilter === tab.id ? 'active' : ''}`}
              onClick={() => setPrivacyFilter(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="pl-search-wrapper">
          <Search className="pl-search-icon" size={18} />
          <input
            type="text"
            className="pl-search-box"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search programs..."
          />
        </div>

        {loading && <p className="pl-placeholder">Loading programs...</p>}
        {error && <p className="pl-error">{error}</p>}
        {!loading && !error && filteredPrograms.length === 0 && (
          <p className="pl-placeholder">No programs found.</p>
        )}

        {!loading && !error && (
          <div className="pl-program-list">
            {filteredPrograms.map(program => {
              
              // ==========================================
              // SECURITY: CAN THIS USER DELETE THIS PROGRAM?
              // ==========================================
              // v1.11.3: isAdmin comes from the database (is_shop_admin RPC),
              // not an email comparison — the admin's address is not in the
              // client bundle. The RLS policies remain the real enforcement.
              const isAdmin = adminCheck === true;
              const isOwner = program.ownerEmail === userEmail;
              const isPublic = program.privacyLevel === 'PUBLIC';
              
              // Only allow delete if they are the Admin OR (they own it AND it is not public)
              const canDelete = isAdmin || (isOwner && !isPublic);

              return (
                <div key={program.name} className="pl-program-card">
                  <div className="pl-program-header" onClick={() => toggleExpand(program.name)}>
                    <div>
                      <div className="pl-program-name">{program.name}</div>
                      
                      <div className="pl-program-meta">
                        {program.categoryName && (
                          <span className="pl-meta-badge"><Layers size={10} /> {program.categoryName}</span>
                        )}
                        <span className="pl-meta-badge"><Dumbbell size={10} /> {program.exercises.size} exercises</span>
                        <span className="pl-meta-badge"><Activity size={10} /> {program.workVolume} rep volume</span>
                        {renderPrivacyBadge(program)}
                      </div>

                    </div>
                    <div className="pl-actions" onClick={e => e.stopPropagation()}>
                      {canDelete && (
                        <button className="pl-delete-btn" onClick={() => handleDelete(program.name)} disabled={deleting === program.name}>
                          <Trash2 size={14} /> <span className="pl-delete-text">{deleting === program.name ? "..." : "Delete"}</span>
                        </button>
                      )}
                    </div>
                  </div>
                  {expandedProgram === program.name && (
                    <div className="pl-expand">
                      {renderProgramPreview(program)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>


      {assignModalOpen && (
        <div className="pl-assign-modal" onClick={() => setAssignModalOpen(false)}>
          <div className="pl-assign-content" onClick={e => e.stopPropagation()}>
            <div className="pl-assign-header">
              <h3 className="pl-assign-title">{assignMode === 'remove' ? 'Remove Programs From Athletes' : assignMode === 'view' ? 'Program Assignments' : 'Assign Programs To Athletes'}</h3>
              <button className="pl-assign-close" onClick={() => setAssignModalOpen(false)}><X size={24} /></button>
            </div>

            {/* Mode tabs: the same popup handles assigning and removing */}
            <div className="pl-privacy-tabs" style={{ marginBottom: 14 }}>
              <button
                className={`pl-privacy-tab ${assignMode === 'assign' ? 'active' : ''}`}
                onClick={() => setAssignMode('assign')}
              >
                Assign
              </button>
              <button
                className={`pl-privacy-tab ${assignMode === 'remove' ? 'active' : ''}`}
                onClick={() => setAssignMode('remove')}
              >
                Remove
              </button>
              <button
                className={`pl-privacy-tab ${assignMode === 'view' ? 'active' : ''}`}
                onClick={() => setAssignMode('view')}
              >
                Assignments
              </button>
            </div>

            {assignMode !== 'view' && (
            <div className="pl-assign-step">
              <h4>Step 1: Select Athlete(s)</h4>
              <div className="pl-select-panel">
                <div className="pl-panel-search-row">
                  <Search size={15} className="pl-athlete-search-icon" />
                  <input
                    type="text"
                    className="pl-panel-search-input"
                    value={athleteSearch}
                    onChange={e => setAthleteSearch(e.target.value)}
                    placeholder="Search athletes..."
                    autoComplete="off"
                  />
                </div>
                <div className="pl-panel-toolbar">
                  <button onClick={selectAllFiltered} className="pl-athlete-action-btn pl-athlete-select-all">Select All Visible</button>
                  <button onClick={clearAthleteSelection} className="pl-athlete-action-btn pl-athlete-clear-all">Clear All</button>
                </div>
                <div className="pl-panel-list">
                  {filteredAthletes.length === 0 ? (
                    <p style={{ padding: 16, color: '#888', textAlign: 'center' }}>No athletes found.</p>
                  ) : filteredAthletes.map(a => (
                    <label key={a.row} className={`pl-athlete-item ${assignAthletes.has(a.row) ? 'selected' : ''}`}>
                      <input type="checkbox" checked={assignAthletes.has(a.row)} onChange={() => toggleAthlete(a.row)} className="pl-athlete-checkbox" />
                      <span className="pl-athlete-name">{a.name}</span>
                    </label>
                  ))}
                </div>
              </div>
              <p className="pl-selection-count">{assignAthletes.size} athlete(s) selected</p>
            </div>
            )}

            <div className="pl-assign-step">
              {assignMode !== 'view' && (
              <h4>{assignMode === 'remove' ? 'Step 2: Select Program Assignment(s) To Remove' : 'Step 2: Select Program(s)'}</h4>
              )}
              {assignMode === 'remove' ? (
                removeLoading ? (
                  <p style={{ padding: 12, color: '#888', textAlign: 'center' }}>Loading assignments…</p>
                ) : (
                  <div className="pl-select-panel">
                    <div className="pl-panel-search-row">
                      <Search size={15} className="pl-athlete-search-icon" />
                      <input
                        type="text"
                        className="pl-panel-search-input"
                        value={removeSearch}
                        onChange={e => setRemoveSearch(e.target.value)}
                        placeholder="Search programs..."
                        autoComplete="off"
                      />
                    </div>
                    <div className="pl-panel-list" style={{ maxHeight: 240 }}>
                    {(() => {
                      // Same multi-token search behavior as the other panels:
                      // case-insensitive, every token must appear in the
                      // program name or the athlete's group name.
                      const tokens = removeSearch.toLowerCase().split(/\s+/).filter(Boolean);
                      const matchesSearch = a => tokens.every(t =>
                        a.programName.toLowerCase().includes(t) || a.athleteName.toLowerCase().includes(t));
                      const groups = selectedRemoveNames
                        .map(name => ({
                          name,
                          items: removeAssignments.filter(a => a.athleteName.toLowerCase() === name.toLowerCase() && matchesSearch(a))
                        }));
                      const anyItems = groups.some(g => g.items.length > 0);
                      if (!anyItems) {
                        return <p style={{ padding: 16, color: '#888', textAlign: 'center' }}>
                          {removeAssignments.length === 0
                            ? 'No assigned programs found for the selected athlete(s).'
                            : 'No matches found.'}
                        </p>;
                      }
                      return groups.map(g => (
                        <div key={g.name} style={{ marginBottom: 12 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', padding: '6px 10px' }}>{g.name}</div>
                          {g.items.length === 0 ? (
                            <div style={{ fontSize: 12, color: '#94a3b8', padding: '0 10px 4px' }}>No assigned programs.</div>
                          ) : g.items.map(a => {
                            const key = a.athleteId + '|' + a.programId;
                            return (
                              <label key={a.assignmentId} className={`pl-athlete-item ${removeSelected.has(key) ? 'selected' : ''}`}>
                                <input type="checkbox" checked={removeSelected.has(key)} onChange={() => toggleRemoveSelection(a)} className="pl-athlete-checkbox" />
                                <span className="pl-athlete-name" style={{ fontWeight: 400 }}>
                                  {a.programName}
                                  <span style={{ fontSize: 11, color: '#94a3b8', marginLeft: 8 }}>
                                    assigned {a.assignedAt ? new Date(a.assignedAt).toLocaleDateString() : ''}
                                  </span>
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      ));
                    })()}
                    </div>
                  </div>
                )
              ) : assignMode === 'view' ? (
                viewLoading ? (
                  <p style={{ padding: 12, color: '#888', textAlign: 'center' }}>Loading assignments…</p>
                ) : (
                  <div className="pl-select-panel">
                    <div className="pl-panel-search-row">
                      <Search size={15} className="pl-athlete-search-icon" />
                      <input
                        type="text"
                        className="pl-panel-search-input"
                        value={viewSearch}
                        onChange={e => setViewSearch(e.target.value)}
                        placeholder="Search athletes or programs..."
                        autoComplete="off"
                      />
                    </div>
                    {(() => {
                      // Same multi-token search behavior as the other panels.
                      const tokens = viewSearch.toLowerCase().split(/\s+/).filter(Boolean);
                      const matchesSearch = a => tokens.every(t =>
                        a.programName.toLowerCase().includes(t) || a.athleteName.toLowerCase().includes(t));
                      const visible = viewAssignments.filter(matchesSearch);
                      if (visible.length === 0) {
                        return <p style={{ padding: 16, color: '#888', textAlign: 'center' }}>
                          {viewAssignments.length === 0
                            ? 'No active assignments right now.'
                            : 'No matches found.'}
                        </p>;
                      }
                      // Group per athlete, alphabetical — same layout as the
                      // Remove tab, minus the checkboxes (read-only overview).
                      const byAthlete = {};
                      visible.forEach(a => {
                        if (!byAthlete[a.athleteName]) byAthlete[a.athleteName] = [];
                        byAthlete[a.athleteName].push(a);
                      });
                      const athletes = Object.keys(byAthlete).sort((x, y) => x.localeCompare(y));
                      return (
                        <>
                          <p className="pl-selection-count">{visible.length} active assignment(s) across {athletes.length} athlete(s)</p>
                          <div className="pl-panel-list" style={{ maxHeight: 480 }}>
                            {athletes.map(name => (
                              <div key={name} style={{ marginBottom: 12 }}>
                                <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', padding: '6px 10px' }}>{name}</div>
                                {byAthlete[name].map(a => (
                                  <div key={a.assignmentId} className="pl-athlete-item" style={{ cursor: 'default' }}>
                                    <span className="pl-athlete-name" style={{ fontWeight: 400 }}>
                                      {a.programName}
                                      <span style={{ fontSize: 11, color: '#94a3b8', marginLeft: 8 }}>
                                        assigned {a.assignedAt ? new Date(a.assignedAt).toLocaleDateString() : ''}
                                      </span>
                                    </span>
                                  </div>
                                ))}
                              </div>
                            ))}
                          </div>
                        </>
                      );
                    })()}
                  </div>
                )
              ) : (
                <>
                  <div className="pl-select-panel">
                    <div className="pl-panel-search-row">
                      <Search size={15} className="pl-athlete-search-icon" />
                      <input
                        type="text"
                        className="pl-panel-search-input"
                        value={programSearch}
                        onChange={e => setProgramSearch(e.target.value)}
                        placeholder="Search programs..."
                        autoComplete="off"
                      />
                    </div>
                    <div className="pl-panel-list">
                      {filteredProgramNames.length === 0 ? (
                        <p style={{ padding: 16, color: '#888', textAlign: 'center' }}>No programs found.</p>
                      ) : filteredProgramNames.map(p => (
                        <label key={p} className={`pl-athlete-item ${assignPrograms.includes(p) ? 'selected' : ''}`}>
                          <input
                            type="checkbox"
                            checked={assignPrograms.includes(p)}
                            onChange={() => toggleProgram(p)}
                            className="pl-athlete-checkbox"
                          />
                          <span className="pl-athlete-name">{p}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <p className="pl-selection-count">{assignPrograms.length} program(s) selected</p>
                </>
              )}
              {assignMode === 'remove' && (
                <p className="pl-multi-select-help">
                  Removing an assignment only takes the program out of that athlete's private library — the program stays in your library, and the athlete's logged history is untouched.
                </p>
              )}
            </div>

            {assignMode !== 'view' && (assignMode === 'assign' ? (
              <button className="pl-assign-confirm-btn" onClick={handleBulkAssign} disabled={bulkAssigning}>
                {bulkAssigning ? 'Assigning...' : `Assign to ${assignAthletes.size} Athlete(s)`}
              </button>
            ) : (
              <button className="pl-assign-confirm-btn" style={{ background: '#dc2626' }} onClick={handleRemoveAssignments} disabled={removing || removeSelected.size === 0}>
                {removing ? 'Removing...' : `Remove ${removeSelected.size} Assignment(s)`}
              </button>
            ))}
          </div>
        </div>
      )}

      {toast && (
        <div className={`pl-toast ${toast.isError ? 'error' : ''}`}>
          {toast.isError ? <X size={16} /> : <CheckCircle size={16} />}
          {toast.message}
        </div>
      )}
      <HelpButton pageName="Program Library" position="bottom-right" />
    </div>
  );
}
