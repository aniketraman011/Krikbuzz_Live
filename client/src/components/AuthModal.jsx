import React from 'react';

export default function AuthModal({
  open,
  mode,
  form,
  error,
  busy,
  onChangeMode,
  onChangeForm,
  onSubmit,
  onClose,
}) {
  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="modal-card">
        <h2 id="auth-modal-title" style={{ margin: '0 0 14px', fontSize: '1.12rem' }}>
          {mode === 'signup' ? 'Create Fan Account' : 'Sign In to Krikbuzz Live'}
        </h2>
        <form onSubmit={onSubmit}>
          {mode === 'signup' && (
            <div className="field">
              <label htmlFor="auth-name">Name</label>
              <input
                id="auth-name"
                className="input"
                required
                value={form.name}
                onChange={(e) => onChangeForm({ ...form, name: e.target.value })}
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="auth-email">Email</label>
            <input
              id="auth-email"
              type="email"
              className="input"
              required
              value={form.email}
              onChange={(e) => onChangeForm({ ...form, email: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <input
              id="auth-password"
              type="password"
              className="input"
              required
              minLength={6}
              value={form.password}
              onChange={(e) => onChangeForm({ ...form, password: e.target.value })}
            />
          </div>

          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}

          <div className="input-row" style={{ marginTop: 14 }}>
            <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={busy}>
              {busy ? 'Please wait...' : mode === 'signup' ? 'Sign Up' : 'Sign In'}
            </button>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
          </div>
        </form>

        <div style={{ marginTop: 14, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
          {mode === 'signup' ? 'Already have an account? ' : 'New fan? '}
          <button
            type="button"
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--accent)',
              cursor: 'pointer',
              padding: 0,
              fontWeight: 700,
            }}
            onClick={() => onChangeMode(mode === 'signup' ? 'login' : 'signup')}
          >
            {mode === 'signup' ? 'Sign In' : 'Create Account'}
          </button>
        </div>
      </div>
    </div>
  );
}
