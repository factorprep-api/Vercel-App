import { useState, useEffect, useCallback } from 'react';
import { createCoachTeam, renameCoachTeam, listMyCoachTeams, listTeamPendingSignups, approveTeamRequest } from '../api';

// =====================================================================
// v1.15.0 — Coach Team panel on the Coach Hub.
// Three states, driven entirely by data:
//   1. No team + not dismissed -> the one-time "self-coaching or coaching
//      others?" card. Creating a team auto-names it "<First>'s Team"
//      (editable input) and is fully reversible later.
//   2. No team + dismissed -> collapsed one-liner so the choice always
//      stays reachable. No team is ever forced on a self-coaching coach.
//   3. Has team(s) -> team card(s) with inline rename + the pending
//      signup approvals for those teams.
// =====================================================================

const DISMISS_KEY = 'fp_coach_selfcoaching_dismissed';

function defaultTeamName(coachName) {
  const first = String(coachName || '').trim().split(/\s+/)[0];
  return first ? `${first}'s Team` : 'My Team';
}

export default function CoachTeamPanel({ coachName }) {
  const [teams, setTeams] = useState(null); // null = loading
  const [pending, setPending] = useState([]);
  const [mode, setMode] = useState('idle'); // idle | setup
  const [teamName, setTeamName] = useState(defaultTeamName(coachName));
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === '1');
  const [renamingId, setRenamingId] = useState(null);
  const [renameValue, setRenameValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null); // { text, error }
  // v1.15.1: the full card only takes space when it has something to do —
  // collapsed to a one-line strip when idle, auto-expanded on pending signups.
  const [expanded, setExpanded] = useState(false);

  const load = useCallback(async () => {
    const res = await listMyCoachTeams();
    const mine = res.teams || [];
    setTeams(mine);
    if (mine.length === 0) return;
    const pRes = await listTeamPendingSignups();
    const mineIds = new Set(mine.map(t => t.id));
    setPending((pRes.pending || []).filter(p => mineIds.has(p.requested_team_id)));
    if (pRes.error) setMsg({ text: pRes.error, error: true });
  }, []);

  useEffect(() => { load(); }, [load]);

  // Auto-expand while attention is needed; idle visits collapse to the strip.
  useEffect(() => {
    if (!teams || teams.length === 0) return;
    const ids = new Set(teams.map(t => t.id));
    if ((pending || []).some(p => ids.has(p.requested_team_id))) setExpanded(true);
  }, [pending, teams]);

  const handleCreateTeam = async () => {
    setBusy(true); setMsg(null);
    const res = await createCoachTeam(teamName);
    if (res.error) {
      setMsg({ text: res.error, error: true });
    } else {
      localStorage.removeItem(DISMISS_KEY);
      setDismissed(false);
      setMode('idle');
      // After creating, keep the full card open so the rename is right there;
      // the next idle visit collapses to the strip.
      setExpanded(true);
      setMsg({ text: 'Team created. Athletes can now select it when they sign up.' });
      await load();
    }
    setBusy(false);
  };

  const handleJustMe = () => {
    localStorage.setItem(DISMISS_KEY, '1');
    setDismissed(true);
    setMode('idle');
  };

  const handleRenameSave = async (teamId) => {
    setBusy(true); setMsg(null);
    const res = await renameCoachTeam(teamId, renameValue);
    if (res.error) {
      setMsg({ text: res.error, error: true });
    } else {
      setRenamingId(null);
      // Rename done — the big card leaves the screen (strip carries the new
      // name and the confirmation), exactly the UX the owner asked for.
      setExpanded(false);
      await load();
    }
    setBusy(false);
  };

  const handleApprove = async (athleteId) => {
    setBusy(true); setMsg(null);
    const res = await approveTeamRequest(athleteId);
    if (res.error) {
      setMsg({ text: res.error, error: true });
    } else {
      setMsg({ text: 'Approved — they are in your team and can now be assigned programs.' });
      await load();
    }
    setBusy(false);
  };

  if (teams === null) return null;

  const cardStyle = {
    background: 'white',
    border: '1px solid #ddd',
    borderRadius: '12px',
    padding: '16px 20px',
    boxShadow: '0 2px 8px rgba(0,0,0,0.06)',
    textAlign: 'left',
    margin: '16px auto 0',
    maxWidth: '760px'
  };
  const btn = (bg, extra = {}) => ({
    padding: '10px 18px',
    background: bg,
    color: 'white',
    border: 'none',
    borderRadius: '8px',
    fontSize: '14px',
    fontWeight: 'bold',
    cursor: busy ? 'not-allowed' : 'pointer',
    opacity: busy ? 0.6 : 1,
    ...extra
  });

  // ---- No team yet ----
  if (teams.length === 0) {
    if (dismissed && mode === 'idle') {
      return (
        <div style={cardStyle}>
          <p style={{ margin: 0, fontSize: 14, color: '#666' }}>
            You're set up for self-coaching — no team needed.{' '}
            <button onClick={() => setMode('setup')} style={{ background: 'none', border: 'none', color: '#008ed3', fontSize: 14, cursor: 'pointer', textDecoration: 'underline', padding: 0 }}>
              Create a team
            </button>{' '}if you start coaching others.
          </p>
          {msg && <p style={{ margin: '8px 0 0', fontSize: 13, color: msg.error ? '#dc2626' : '#2e7d32' }}>{msg.text}</p>}
        </div>
      );
    }
    return (
      <div style={cardStyle}>
        <h3 style={{ margin: '0 0 6px', fontSize: 17, color: '#333' }}>Just you, or coaching others?</h3>
        <p style={{ margin: '0 0 14px', fontSize: 14, color: '#666' }}>
          Self-coaching needs no team. If athletes will sign up and join you, create one — it's auto-named and you can rename it any time.
        </p>
        {mode !== 'setup' ? (
          <div style={{ display: 'flex', gap: 12 }}>
            <button style={btn('#64748b')} disabled={busy} onClick={handleJustMe}>Just me (self-coaching)</button>
            <button style={btn('#008ed3')} disabled={busy} onClick={() => { setTeamName(defaultTeamName(coachName)); setMode('setup'); }}>I'll coach others — create my team</button>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <input
              value={teamName}
              onChange={e => setTeamName(e.target.value)}
              maxLength={60}
              placeholder="Team name"
              style={{ flex: 1, minWidth: 0, padding: '10px 12px', border: '2px solid #ddd', borderRadius: 8, fontSize: 14, boxSizing: 'border-box' }}
            />
            <button style={btn('#008ed3')} disabled={busy || !teamName.trim()} onClick={handleCreateTeam}>Create team</button>
            <button style={btn('#94a3b8')} disabled={busy} onClick={() => setMode('idle')}>Cancel</button>
          </div>
        )}
        {msg && <p style={{ margin: '10px 0 0', fontSize: 13, color: msg.error ? '#dc2626' : '#2e7d32' }}>{msg.text}</p>}
      </div>
    );
  }

  // ---- Has team(s): rename + pending approvals ----
  const myTeamIds = new Set(teams.map(t => t.id));
  const myPending = pending.filter(p => myTeamIds.has(p.requested_team_id));

  // Idle strip: nothing pending and not expanded -> one quiet line. The
  // moment a pending signup arrives (or "manage" is tapped) the full card
  // returns. Never a forced popup sitting on the hub all day.
  if (!expanded && myPending.length === 0) {
    const names = teams.map(t => t.name).join(', ');
    return (
      <div style={{ ...cardStyle, padding: '10px 16px' }}>
        <p style={{ margin: 0, fontSize: 14, color: '#333' }}>
          ✓ <strong>{names}</strong> set up — no pending signups.{' '}
          <button onClick={() => setExpanded(true)} style={{ background: 'none', border: 'none', color: '#008ed3', fontSize: 14, cursor: 'pointer', textDecoration: 'underline', padding: 0 }}>
            manage
          </button>
        </p>
        {msg && <p style={{ margin: '6px 0 0', fontSize: 13, color: msg.error ? '#dc2626' : '#2e7d32' }}>{msg.text}</p>}
      </div>
    );
  }

  return (
    <div style={cardStyle}>
      {teams.map(t => (
        <div key={t.id} style={{ marginBottom: 14 }}>
          {renamingId === t.id ? (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <input
                value={renameValue}
                onChange={e => setRenameValue(e.target.value)}
                maxLength={60}
                style={{ flex: 1, minWidth: 0, padding: '8px 10px', border: '2px solid #ddd', borderRadius: 8, fontSize: 14, boxSizing: 'border-box' }}
              />
              <button style={btn('#008ed3', { padding: '8px 14px' })} disabled={busy || !renameValue.trim()} onClick={() => handleRenameSave(t.id)}>Save</button>
              <button style={btn('#94a3b8', { padding: '8px 14px' })} disabled={busy} onClick={() => setRenamingId(null)}>Cancel</button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
              <h3 style={{ margin: 0, fontSize: 17, color: '#333' }}>{t.name}</h3>
              {t.club_name && t.club_id !== '00000000-0000-0000-0000-0000000aa101' && <span style={{ fontSize: 12, color: '#94a3b8' }}>{t.club_name}</span>}
              <button onClick={() => { setRenamingId(t.id); setRenameValue(t.name); }} style={{ background: 'none', border: 'none', color: '#008ed3', fontSize: 13, cursor: 'pointer', textDecoration: 'underline', padding: 0 }}>
                rename
              </button>
            </div>
          )}
        </div>
      ))}

      <div style={{ borderTop: '1px solid #eee', paddingTop: 12 }}>
        <p style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 'bold', color: '#555' }}>
          Pending signups {myPending.length > 0 ? `(${myPending.length})` : ''}
        </p>
        {myPending.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: '#94a3b8' }}>
            No pending signups right now. New signups who pick your team appear here for one-click approval.
          </p>
        ) : myPending.map((p, i) => (
          <div key={p.id} style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', padding: '8px 0', borderTop: i > 0 ? '1px solid #f1f5f9' : 'none' }}>
            <span style={{ fontSize: 14, color: '#333' }}>
              {p.name || p.email || p.id}
              {p.email && <span style={{ fontSize: 12, color: '#94a3b8' }}> · {p.email}</span>}
              {p.requested_team_name && <span style={{ fontSize: 12, color: '#94a3b8' }}> · {p.requested_team_name}</span>}
            </span>
            <button style={btn('#2e7d32', { padding: '8px 14px' })} disabled={busy} onClick={() => handleApprove(p.id)}>Approve</button>
          </div>
        ))}
      </div>
      {msg && <p style={{ margin: '10px 0 0', fontSize: 13, color: msg.error ? '#dc2626' : '#2e7d32' }}>{msg.text}</p>}
    </div>
  );
}
