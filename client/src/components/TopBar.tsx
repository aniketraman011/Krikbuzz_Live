import React from 'react';
import { Bell, BellOff, LogIn, LogOut, Shield, Tv } from 'lucide-react';
import { getAvatarColor, getInitials } from '../utils/ballFormat';
import type { User, WsStatus } from '../types';

interface TopBarProps {
  wsStatus: WsStatus;
  notifyEnabled: boolean;
  onToggleNotifications: () => void;
  user: User | null;
  onOpenAuth: () => void;
  onLogout: () => void;
  viewMode: 'broadcast' | 'admin';
  onToggleAdminView: () => void;
}

export default function TopBar({
  wsStatus,
  notifyEnabled,
  onToggleNotifications,
  user,
  onOpenAuth,
  onLogout,
  viewMode,
  onToggleAdminView,
}: TopBarProps) {
  const isAdmin = user?.role === 'admin';
  const statusLabel =
    wsStatus === 'live'
      ? 'LIVE'
      : wsStatus === 'reconnecting'
        ? 'RECONNECTING'
        : 'CONNECTING';

  return (
    <header className="site-header">
      <div className="header-inner">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            KB
          </div>
          <div>
            <h1 className="brand-title">
              Krikbuzz Live
              {isAdmin && <span className="admin-role-pill header-admin-pill">ADMIN</span>}
            </h1>
            <div className="brand-sub">
              {isAdmin && viewMode === 'admin'
                ? 'Admin Control Room'
                : 'Real-time AI Match Centre'}
            </div>
          </div>
        </div>

        <div className="header-actions">
          <span className="live-pill" aria-live="polite" title="Live Connection Status">
            <span className={`live-dot ${wsStatus}`} />
            {statusLabel}
          </span>

          <button
            type="button"
            className="btn btn-icon"
            onClick={onToggleNotifications}
            aria-label={notifyEnabled ? 'Disable wicket notifications' : 'Enable wicket notifications'}
            title="Wicket Notifications"
          >
            {notifyEnabled ? <Bell size={16} color="var(--green)" /> : <BellOff size={16} />}
          </button>

          {isAdmin && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={onToggleAdminView}
            >
              {viewMode === 'admin' ? (
                <>
                  <Tv size={15} />
                  <span className="hide-mobile">Broadcast</span>
                </>
              ) : (
                <>
                  <Shield size={15} />
                  <span className="hide-mobile">Admin Panel</span>
                </>
              )}
            </button>
          )}

          {user ? (
            <button
              type="button"
              className="btn profile-btn"
              onClick={onLogout}
              aria-label={`Sign out ${user.name}`}
              title={`Signed in as ${user.email} (${user.role}) — click to sign out`}
            >
              {user.avatar ? (
                <img
                  src={user.avatar}
                  alt=""
                  className="topbar-avatar"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span
                  className="topbar-avatar topbar-initials"
                  style={{ background: isAdmin ? 'var(--red)' : getAvatarColor(user.name), color: isAdmin ? '#fff' : '#101114' }}
                  aria-hidden="true"
                >
                  {isAdmin ? <Shield size={12} /> : getInitials(user.name)}
                </span>
              )}
              <span className="hide-mobile">{user.name}</span>
              <LogOut size={14} color="var(--text-secondary)" />
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={onOpenAuth}>
              <LogIn size={15} />
              <span>Sign In</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
