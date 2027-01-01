import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

// v1.16.0 security hardening: invisible Cloudflare Turnstile gate for the
// auth flows (sign-up / sign-in / forgot-password / set-new-password).
// Supabase Auth consumes a `captchaToken` on those calls; this widget mints
// it with appearance 'interaction-only', so a real user normally sees
// NOTHING — browser signals solve the challenge in the background, and at
// most a single "Verify you are human" checkbox appears when Turnstile wants
// interaction. No image grids, ever.
//
// Graceful degradation: when VITE_TURNSTILE_SITE_KEY is not set the gate is
// inert — takeToken() resolves to '' and the auth calls proceed unchanged.
// This keeps deploys safe in the window before the dashboard CAPTCHA keys
// are created and in local dev.

const SITE_KEY = (import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim();
export const TURNSTILE_ENABLED = SITE_KEY.length > 0;

let scriptPromise = null;
function loadTurnstileScript() {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.turnstile) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => { scriptPromise = null; reject(new Error('Turnstile script failed to load')); };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

const TurnstileGate = forwardRef(function TurnstileGate(_props, ref) {
  const containerRef = useRef(null);
  const widgetIdRef = useRef(null);
  const tokenRef = useRef('');
  const waitersRef = useRef([]);

  const settle = (token) => {
    tokenRef.current = token;
    const waiters = waitersRef.current;
    waitersRef.current = [];
    waiters.forEach((resolve) => resolve(token));
  };

  const renderWidget = () => {
    if (!containerRef.current || typeof window === 'undefined' || !window.turnstile) return;
    if (widgetIdRef.current != null) {
      try { window.turnstile.remove(widgetIdRef.current); } catch { /* already gone */ }
      widgetIdRef.current = null;
    }
    try {
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: SITE_KEY,
        appearance: 'interaction-only',
        callback: (token) => settle(token || ''),
        'expired-callback': () => { settle(''); setTimeout(renderWidget, 0); },
        'error-callback': () => { settle(''); return true; }
      });
    } catch { /* render race on unmount — ignore */ }
  };

  useEffect(() => {
    if (!TURNSTILE_ENABLED) return undefined;
    let dead = false;
    loadTurnstileScript()
      .then(() => { if (!dead) renderWidget(); })
      .catch(() => { /* blocked script: auth proceeds tokenless */ });
    return () => {
      dead = true;
      if (widgetIdRef.current != null && typeof window !== 'undefined' && window.turnstile) {
        try { window.turnstile.remove(widgetIdRef.current); } catch { /* already gone */ }
        widgetIdRef.current = null;
      }
    };
  }, []);

  useImperativeHandle(ref, () => ({
    // Returns a token for ONE auth call. Invisible widgets usually mint a
    // token immediately on render; if none is ready yet (fresh page load,
    // previous token consumed) wait briefly for the callback. A handed-out
    // token is consumed — Turnstile tokens are single-use and expire in
    // ~5 minutes — so the widget resets for the next attempt.
    takeToken: () => {
      if (!TURNSTILE_ENABLED) return Promise.resolve('');
      if (tokenRef.current) {
        const token = tokenRef.current;
        settle('');
        setTimeout(renderWidget, 0);
        return Promise.resolve(token);
      }
      return new Promise((resolve) => {
        const timeout = setTimeout(() => {
          waitersRef.current = waitersRef.current.filter((w) => w !== waiter);
          resolve('');
        }, 6000);
        const waiter = (token) => {
          clearTimeout(timeout);
          settle('');
          setTimeout(renderWidget, 0);
          resolve(token);
        };
        waitersRef.current.push(waiter);
      });
    },
    reset: () => {
      if (!TURNSTILE_ENABLED) return;
      settle('');
      setTimeout(renderWidget, 0);
    }
  }), []);

  if (!TURNSTILE_ENABLED) return null;
  return <div ref={containerRef} />;
});

export default TurnstileGate;
