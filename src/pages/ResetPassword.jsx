import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../supabase';
import { Eye, EyeOff } from 'lucide-react';
import TurnstileGate from '../components/TurnstileGate';
import { isLeakedPasswordError } from '../utils/authErrors';

// v1.13.1: Landing page for the "reset your password" link in the email
// sent by Login's forgot-password form (resetPasswordForEmail redirects
// here). Supabase parses the #access_token from the URL and establishes a
// recovery session automatically; this page listens for the resulting
// PASSWORD_RECOVERY event, then lets the user set a new password via
// auth.updateUser. After success the session is cleared and the user is
// sent back to /login to sign in with the new password.
export default function ResetPassword() {
  const navigate = useNavigate();
  const [checked, setChecked] = useState(false);   // finished checking the link
  const [ready, setReady] = useState(false);       // valid recovery session detected
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // v1.16.0 security hardening: invisible Turnstile + breached-password alert.
  const captchaRef = useRef(null);
  const [leakAlert, setLeakAlert] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    // Supabase fires PASSWORD_RECOVERY once the token in the URL hash has
    // been exchanged for a recovery session.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') { setReady(true); setChecked(true); }
    });
    // Fallback: if the session was established before this listener attached
    // (e.g. a slow render), a live session means the link worked anyway.
    supabase.auth.getSession().then(({ data }) => {
      if (data?.session) setReady(true);
      setChecked(true);
    });
    return () => subscription.unsubscribe();
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (password !== confirm) { setError('The two passwords do not match.'); return; }
    if (password.length < 6) { setError('Password must be at least 6 characters.'); return; }
    setLoading(true);
    try {
      const captchaToken = await (captchaRef.current?.takeToken?.() || Promise.resolve(''));
      const { error: updateError } = await supabase.auth.updateUser({ password }, { captchaToken });
      if (updateError) {
        if (isLeakedPasswordError(updateError)) {
          // Breached password: prominent alert below, not a buried error line.
          setLeakAlert(true);
          setError('');
          return;
        }
        throw updateError;
      }
      // Clear the recovery session so the next visit to /login is a clean
      // sign-in with the new password.
      await supabase.auth.signOut();
      setDone(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      // Single-use Turnstile token — always rearm for the next attempt.
      captchaRef.current?.reset?.();
    }
  };

  const backToLogin = () => navigate('/login');

  const cardShell = (children) => (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: '100vh',
      background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
      fontFamily: '"Roboto Flex", "Roboto", sans-serif'
    }}>
      <div style={{
        background: 'white',
        padding: '40px',
        borderRadius: '12px',
        boxShadow: '0 10px 40px rgba(0,0,0,0.2)',
        width: '100%',
        maxWidth: '400px'
      }}>
        <h1 style={{ textAlign: 'center', color: '#008ed3', marginBottom: '30px', fontSize: '28px', fontWeight: '700' }}>FactorPrep</h1>
        {children}
      </div>
    </div>
  );

  return renderPage();

  function renderPage() {
    // Still exchanging the token from the email link
    if (!checked) {
      return cardShell(
        <p style={{ textAlign: 'center', color: '#555', fontSize: '15px' }}>Verifying reset link...</p>
      );
    }

    // No recovery session — bad/expired/already-used link
    if (!ready) {
      return cardShell(
        <>
          <div style={{ background: '#fee2e2', color: '#dc2626', padding: '12px', borderRadius: '6px', marginBottom: '20px', fontSize: '14px' }}>
            This password reset link is invalid, expired or has already been used.
          </div>
          <div style={{ textAlign: 'center' }}>
            <button type="button" onClick={backToLogin} style={{ background: 'none', border: 'none', color: '#008ed3', fontSize: '14px', cursor: 'pointer', textDecoration: 'underline' }}>
              ← Back to Login (request a new link)
            </button>
          </div>
        </>
      );
    }

    // Password has been changed successfully
    if (done) {
      return cardShell(
        <>
          <div style={{ background: '#dcfce7', color: '#15803d', padding: '12px', borderRadius: '6px', marginBottom: '20px', fontSize: '14px' }}>
            Your password has been changed. Sign in with your new password.
          </div>
          <div style={{ textAlign: 'center' }}>
            <button type="button" onClick={backToLogin} style={{ background: 'none', border: 'none', color: '#008ed3', fontSize: '14px', cursor: 'pointer', textDecoration: 'underline' }}>
              ← Back to Login
            </button>
          </div>
        </>
      );
    }

    return cardShell(
      <>
        {/* v1.16.0: invisible Turnstile — renders nothing until interaction is required */}
        <TurnstileGate ref={captchaRef} />

        {leakAlert && (
          <div style={{ background: '#fef2f2', border: '2px solid #dc2626', padding: '14px', borderRadius: '8px', marginBottom: '20px' }}>
            <p style={{ margin: 0, fontWeight: 'bold', color: '#b91c1c', fontSize: '15px' }}>⚠️ That password appears in a known data breach</p>
            <p style={{ margin: '8px 0 0', color: '#7f1d1d', fontSize: '13px' }}>
              It can't be used because it has been exposed in credential leaks. Please choose a different, stronger password.
            </p>
          </div>
        )}

        {error && (
          <div style={{ background: '#fee2e2', color: '#dc2626', padding: '12px', borderRadius: '6px', marginBottom: '20px', fontSize: '14px' }}>
            {error}
          </div>
        )}
        <form onSubmit={handleSubmit}>
          <div style={{ marginBottom: '20px' }}>
            <label style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold', color: '#555', fontSize: '14px' }}>New Password</label>
            <div style={{ position: 'relative' }}>
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
                minLength={6}
                style={{
                  width: '100%',
                  padding: '12px 45px 12px 12px',
                  border: '2px solid #ddd',
                  borderRadius: '6px',
                  fontSize: '16px',
                  boxSizing: 'border-box'
                }}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                style={{
                  position: 'absolute',
                  right: '12px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  color: '#666',
                  padding: 0,
                  display: 'flex'
                }}
              >
                {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
              </button>
            </div>
          </div>

          <div style={{ marginBottom: '24px' }}>
            <label style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold', color: '#555', fontSize: '14px' }}>Confirm New Password</label>
            <input
              type={showPassword ? 'text' : 'password'}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="••••••••"
              required
              minLength={6}
              style={{
                width: '100%',
                padding: '12px',
                border: '2px solid #ddd',
                borderRadius: '6px',
                fontSize: '16px',
                boxSizing: 'border-box'
              }}
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            style={{ width: '100%', padding: '14px', background: loading ? '#9ca3af' : '#008ed3', color: 'white', border: 'none', borderRadius: '6px', fontSize: '16px', fontWeight: 'bold', cursor: loading ? 'not-allowed' : 'pointer', marginBottom: '20px' }}>
            {loading ? 'Saving...' : 'Set New Password'}
          </button>
          <div style={{ textAlign: 'center' }}>
            <button type="button" onClick={backToLogin} style={{ background: 'none', border: 'none', color: '#008ed3', fontSize: '14px', cursor: 'pointer', textDecoration: 'underline' }}>
              ← Back to Login
            </button>
          </div>
        </form>
      </>
    );
  }
}
