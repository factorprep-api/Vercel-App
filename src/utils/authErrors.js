// v1.16.0 security hardening: friendly classification of Supabase Auth
// (GoTrue) errors. GoTrue's message wording has drifted across versions, so
// classify on the machine error code OR the human wording — both.

// Leaked-password protection rejects sign-ups and password updates whose
// password appears in a known data breach (error code weak_password).
export const isLeakedPasswordError = (err) =>
  err?.code === 'weak_password' || /leak|breach|compromis/i.test(String(err?.message || ''));

// Email confirmation required: sign-in (or token use) before the signup
// confirmation link was clicked.
export const isEmailNotConfirmedError = (err) =>
  err?.code === 'email_not_confirmed' || /not confirmed|not verified|confirm your email/i.test(String(err?.message || ''));
