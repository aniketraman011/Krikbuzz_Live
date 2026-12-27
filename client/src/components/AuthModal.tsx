import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Lock, Mail, ShieldCheck, User, X } from 'lucide-react';
import type { AuthFormState } from '../types';

function GoogleLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M12 10.2v3.92h5.45c-.24 1.26-.96 2.32-2.04 3.04l3.3 2.56c1.92-1.77 3.03-4.38 3.03-7.48 0-.72-.06-1.41-.19-2.04H12z"
      />
      <path
        fill="#34A853"
        d="M12 22c2.74 0 5.04-.91 6.72-2.46l-3.3-2.56c-.91.61-2.07.98-3.42.98-2.63 0-4.86-1.77-5.66-4.16H2.93v2.62C4.6 19.74 8.03 22 12 22z"
      />
      <path
        fill="#4A90E2"
        d="M6.34 13.8A5.95 5.95 0 0 1 6.02 12c0-.63.11-1.24.32-1.8V7.58H2.93A9.99 9.99 0 0 0 2 12c0 1.61.39 3.14 1.07 4.42l3.27-2.62z"
      />
      <path
        fill="#FBBC05"
        d="M12 6.04c1.49 0 2.83.51 3.88 1.52l2.91-2.91C17.04 3.02 14.74 2 12 2 8.03 2 4.6 4.26 2.93 7.58l3.41 2.62C7.14 7.81 9.37 6.04 12 6.04z"
      />
    </svg>
  );
}

interface AuthModalProps {
  open: boolean;
  mode: 'login' | 'signup';
  form: AuthFormState;
  error: string;
  busy: boolean;
  googleClientId: string | null;
  onGoogleCredential: (credential: string) => void;
  onChangeMode: (mode: 'login' | 'signup') => void;
  onChangeForm: (form: AuthFormState) => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}

export default function AuthModal({
  open,
  mode,
  form,
  error,
  busy,
  googleClientId,
  onGoogleCredential,
  onChangeMode,
  onChangeForm,
  onSubmit,
  onClose,
}: AuthModalProps) {
  const [showPassword, setShowPassword] = useState(false);
  const [showSetupHint, setShowSetupHint] = useState(false);
  const [gsiReady, setGsiReady] = useState(false);
  const [localError, setLocalError] = useState('');
  const googleBtnRef = useRef<HTMLDivElement>(null);
  const credentialHandlerRef = useRef(onGoogleCredential);
  const initializedClientIdRef = useRef<string | null>(null);

  useEffect(() => {
    credentialHandlerRef.current = onGoogleCredential;
  }, [onGoogleCredential]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) {
      setShowPassword(false);
      setShowSetupHint(false);
      setLocalError('');
    }
  }, [open]);

  useEffect(() => {
    if (!open || !googleClientId) return undefined;

    let cancelled = false;
    let pollTimer: number | null = null;

    function mountButton() {
      if (cancelled || !googleBtnRef.current) return false;
      const gsi = window.google?.accounts?.id;
      if (!gsi) return false;

      if (initializedClientIdRef.current !== googleClientId) {
        gsi.initialize({
          client_id: googleClientId,
          ux_mode: 'popup',
          itp_support: true,
          auto_select: false,
          cancel_on_tap_outside: true,
          use_fedcm_for_prompt: false,
          callback: (response: { credential?: string }) => {
            if (response?.credential) {
              setLocalError('');
              credentialHandlerRef.current?.(response.credential);
            } else {
              console.warn('[Google Auth] Callback received no credential:', response);
              setLocalError('Google did not return a sign-in token. Please try again or use email login.');
            }
          },
        });
        initializedClientIdRef.current = googleClientId;
      }

      googleBtnRef.current.innerHTML = '';
      const width = Math.min(368, Math.max(240, googleBtnRef.current.offsetWidth || 360));
      gsi.renderButton(googleBtnRef.current, {
        theme: 'filled_black',
        size: 'large',
        shape: 'rectangular',
        text: mode === 'signup' ? 'signup_with' : 'continue_with',
        width,
        logo_alignment: 'left',
      });
      setGsiReady(true);
      return true;
    }

    if (!mountButton()) {
      let attempts = 0;
      pollTimer = window.setInterval(() => {
        attempts += 1;
        if (mountButton() || attempts > 30) {
          if (pollTimer) window.clearInterval(pollTimer);
          if (attempts > 30 && !cancelled) {
            setLocalError(
              'Google Sign-In script was blocked or failed to load (Brave Shields or an ad blocker may be blocking accounts.google.com).'
            );
          }
        }
      }, 200);
    }

    return () => {
      cancelled = true;
      if (pollTimer) window.clearInterval(pollTimer);
    };
  }, [open, googleClientId, mode]);

  if (!open) return null;

  const isSignup = mode === 'signup';

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="auth-modal">
        <div className="auth-accent-bar" aria-hidden="true" />

        <button
          type="button"
          className="auth-close"
          onClick={onClose}
          aria-label="Close sign in dialog"
        >
          <X size={18} />
        </button>

        <div className="auth-header">
          <div className="brand-mark auth-brand-mark" aria-hidden="true">
            KB
          </div>
          <h2 id="auth-modal-title" className="auth-title">
            {isSignup ? 'Create your fan account' : 'Sign in to Krikbuzz Live'}
          </h2>
          <p className="auth-subtitle">
            {isSignup
              ? 'Predict overs, climb the leaderboard, and join live match chat.'
              : 'Welcome back. Pick up right where the innings left off.'}
          </p>
        </div>

        <div className="auth-segment" role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            aria-selected={!isSignup}
            className={`auth-segment-btn ${!isSignup ? 'active' : ''}`}
            onClick={() => onChangeMode('login')}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isSignup}
            className={`auth-segment-btn ${isSignup ? 'active' : ''}`}
            onClick={() => onChangeMode('signup')}
          >
            Create Account
          </button>
        </div>

        <div className="auth-google-wrap">
          {googleClientId ? (
            <>
              <div ref={googleBtnRef} className="auth-gsi-container" />
              {!gsiReady && <div className="skeleton" style={{ height: 42, borderRadius: 8 }} />}
            </>
          ) : (
            <button
              type="button"
              className="auth-google-btn"
              onClick={() => setShowSetupHint((s) => !s)}
              disabled={busy}
            >
              <GoogleLogo />
              <span>{isSignup ? 'Sign up with Google' : 'Continue with Google'}</span>
            </button>
          )}
        </div>

        {showSetupHint && !googleClientId && (
          <div className="alert auth-setup-hint" role="status">
            <strong>Google OAuth setup needed:</strong> Create an{' '}
            <em>OAuth 2.0 Client ID (Web application)</em> in Google Cloud Console, add{' '}
            <code>GOOGLE_CLIENT_ID=...</code> to your environment variables, and redeploy/restart.
          </div>
        )}

        <div className="auth-divider" aria-hidden="true">
          <span>or continue with email</span>
        </div>

        <form onSubmit={onSubmit} className="auth-form">
          {isSignup && (
            <div className="field">
              <label htmlFor="auth-name">Full name</label>
              <div className="auth-input-wrap">
                <User size={16} className="auth-input-icon" aria-hidden="true" />
                <input
                  id="auth-name"
                  className="input auth-input"
                  placeholder="e.g. Virat Sharma"
                  autoComplete="name"
                  required
                  value={form.name}
                  onChange={(e) => onChangeForm({ ...form, name: e.target.value })}
                />
              </div>
            </div>
          )}

          <div className="field">
            <label htmlFor="auth-email">Email address</label>
            <div className="auth-input-wrap">
              <Mail size={16} className="auth-input-icon" aria-hidden="true" />
              <input
                id="auth-email"
                type="email"
                className="input auth-input"
                placeholder="you@example.com"
                autoComplete="email"
                required
                value={form.email}
                onChange={(e) => onChangeForm({ ...form, email: e.target.value })}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <div className="auth-input-wrap">
              <Lock size={16} className="auth-input-icon" aria-hidden="true" />
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                className="input auth-input auth-input-pw"
                placeholder={isSignup ? 'Create a password (6+ chars)' : 'Enter your password'}
                autoComplete={isSignup ? 'new-password' : 'current-password'}
                required
                minLength={6}
                value={form.password}
                onChange={(e) => onChangeForm({ ...form, password: e.target.value })}
              />
              <button
                type="button"
                className="auth-eye-btn"
                onClick={() => setShowPassword((p) => !p)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            {isSignup && <div className="auth-hint">Minimum 6 characters</div>}
          </div>

          {(localError || error) && (
            <div className="alert alert-error" role="alert">
              {localError || error}
            </div>
          )}

          <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
            {busy ? 'Please wait...' : isSignup ? 'Create Fan Account' : 'Sign In'}
          </button>
        </form>

        <div className="auth-footer">
          <span className="auth-trust">
            <ShieldCheck size={14} color="var(--green)" aria-hidden="true" />
            Protected with verified OAuth &amp; JWT sessions
          </span>
        </div>
      </div>
    </div>
  );
}
