import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import ShopPill from '../components/ShopPill';
import HelpButton from '../components/HelpButton';
import CoachTeamPanel from '../components/CoachTeamPanel';
import { Wrench, BookOpen, Dumbbell, Pencil, BarChart2, User, Activity } from 'lucide-react';

export default function CoachHub() {
  const navigate = useNavigate();
  const { athleteName, role, isLoading: authLoading } = useAuth();
  if (authLoading) return (
    <div style={{ fontFamily: '"Roboto Flex", sans-serif', display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', backgroundColor: '#f8fafc' }}>
      <p>Loading...</p>
    </div>
  );

    const cards = [
    { title: 'Program Builder', desc: 'Create and edit training programs', icon: Wrench, path: '/program-builder', color: '#008ed3', bgImage: '/program-builder-card.png' },
    { title: 'Program Library', desc: 'View and manage programs', icon: BookOpen, path: '/program-library', color: '#2e7d32', bgImage: '/program-library-card.png' },
    { title: 'Coach Results', desc: 'View athlete progress', icon: BarChart2, path: '/coach-results', color: '#005d8a', bgImage: '/coach-results-card.png' },
    { title: 'Team Schedule', desc: 'Manage loads & ACWR', icon: Activity, path: '/coach-schedule', color: '#f59e0b', bgImage: '/team-schedule-card.png' },
    { title: 'Exercise Library', desc: 'Search all exercise videos', icon: Dumbbell, path: '/exercise-library?viewMode=coach', color: '#d3ca17', bgImage: '/exercise-library-card-v2.png' },
    { title: 'Drill Designer', desc: 'Draw and save training drills', icon: Pencil, path: '/whiteboard', color: '#6d28d9', bgImage: '/whiteboard-card.png' },
    { title: 'Athlete Hub', desc: 'Use the app as an athlete', icon: User, path: '/athlete-hub', color: '#e65100', bgImage: '/athlete-hub-card.png', external: true }
  ];

  return (
    <div style={{ fontFamily: '"Roboto Flex", sans-serif', padding: '4px', backgroundColor: '#f8fafc', minHeight: 'calc(100vh - 60px)' }}>
      <ShopPill />
      <div className="hub-title-wrapper" style={{ textAlign: 'center', paddingTop: '4px' }}>
        <h1 className="hub-title-mobile" style={{ fontSize: '28px', color: '#333', margin: '0', marginBottom: '4px' }}>Coach Hub</h1>
        <p className="hub-welcome" style={{ color: '#666', fontSize: '15px' }}>Welcome, {athleteName || 'Coach'}</p>
      </div>

      {/* v1.15.0: self-coaching vs team choice, team rename, and the coach's
          pending-signup approvals — rendered only for coach accounts. */}
      {role === 'coach' && <CoachTeamPanel coachName={athleteName} />}

      <div className="hub-cards" style={{ display: 'flex', gap: '24px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '16px' }}>
        {cards.map((card, i) => (
          <div
            key={i}
            onClick={() => card.external ? window.open(card.path, '_blank') : navigate(card.path)}
            style={{
              flex: '1 1 250px',
              maxWidth: '300px',
              height: '240px',
              background: card.bgImage ? `url(${card.bgImage}) center top / cover` : 'white',
              border: '1px solid #ddd',
              borderRadius: '12px',
              padding: '12px',
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(0,0,0,0.06)',
              transition: 'transform 0.15s, box-shadow 0.15s',
              position: 'relative',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'flex-end'
            }}
            onMouseEnter={e => {
              e.currentTarget.style.transform = 'translateY(-3px)';
              e.currentTarget.style.boxShadow = '0 6px 20px rgba(0,0,0,0.1)';
            }}
            onMouseLeave={e => {
              e.currentTarget.style.transform = 'translateY(0)';
              e.currentTarget.style.boxShadow = '0 2px 8px rgba(0,0,0,0.06)';
            }}
          >
            {card.bgImage ? (
              <>
                <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, background: 'linear-gradient(to top, rgba(0,0,0,0.5) 0%, rgba(0,0,0,0) 60%)' }} />
                <div style={{ position: 'relative', zIndex: 1, textAlign: 'left' }}>
                  <h2 style={{ fontSize: '18px', color: '#ffffff', marginBottom: '4px', fontWeight: '700', lineHeight: '1.2' }}>{card.title}</h2>
                  <p style={{ fontSize: '13px', color: 'rgba(255,255,255,0.85)', lineHeight: '1.4' }}>{card.desc}</p>
                </div>
              </>
            ) : (
              <>
                <div style={{
                  width: '50px', height: '50px', borderRadius: '50%', background: card.color,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  marginBottom: '16px'
                }}>
                  <card.icon size={24} color="white" strokeWidth={2} />
                </div>
                <h2 style={{ fontSize: '18px', color: '#333', marginBottom: '6px' }}>{card.title}</h2>
                <p style={{ fontSize: '13px', color: '#888' }}>{card.desc}</p>
              </>
            )}
          </div>
        ))}
      </div>

      <HelpButton pageName="Coach Hub" position="bottom-right" />
    </div>
  );
}
