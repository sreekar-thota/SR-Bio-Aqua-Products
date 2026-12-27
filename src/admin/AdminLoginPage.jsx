import React, { useState, useEffect } from 'react';
import { Lock, AlertCircle, Eye, EyeOff, ArrowLeft } from 'lucide-react';
import { adminApi } from './adminApi';
import { INVOICE_ASSET_URLS } from '../invoice/invoiceAssets';

export default function AdminLoginPage({ onLoginSuccess }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [configured, setConfigured] = useState(true);

  useEffect(() => {
    adminApi
      .authStatus()
      .then((res) => {
        setConfigured(Boolean(res.configured));
      })
      .catch(() => {
        // Leave configured=true so user sees explicit API error on submit
      });
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await adminApi.login(username.trim(), password);
      onLoginSuccess(res);
    } catch (err) {
      setError(err.message || 'Invalid username or password');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="admin-login-screen">
      <div className="admin-login-card">
        <div className="admin-login-header">
          <img
            src={INVOICE_ASSET_URLS.logoUrl}
            alt="SR Bio Aqua Products"
            className="admin-login-logo"
          />
          <h1 className="admin-login-title">Admin Login</h1>
          <p className="admin-login-sub">SR Bio Aqua Products — Authorized Access Only</p>
        </div>

        {!configured && (
          <div className="admin-banner admin-banner-warning" role="alert">
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <div>
              <strong>Server authentication is not configured yet.</strong>
              <br />
              Set <code>ADMIN_USERNAME</code>, <code>ADMIN_PASSWORD_HASH</code>, and{' '}
              <code>SESSION_SECRET</code> in your server environment variables (see{' '}
              <code>.env.example</code>) and restart or redeploy.
            </div>
          </div>
        )}

        {error && (
          <div className="admin-banner admin-banner-error" role="alert">
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="admin-login-form" autoComplete="off">
          <div className="admin-field">
            <label className="admin-label" htmlFor="admin-username">Username</label>
            <input
              id="admin-username"
              type="text"
              className="admin-input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              autoFocus
              placeholder="Enter username"
            />
          </div>

          <div className="admin-field">
            <label className="admin-label" htmlFor="admin-password">Password</label>
            <div className="admin-password-wrap">
              <input
                id="admin-password"
                type={showPassword ? 'text' : 'password'}
                className="admin-input"
                style={{ paddingRight: '2.4rem' }}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                placeholder="Enter password"
              />
              <button
                type="button"
                className="admin-password-toggle"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            className="admin-btn admin-btn-primary"
            disabled={submitting || !configured}
            style={{ width: '100%', padding: '0.68rem' }}
          >
            <Lock size={16} />
            <span>{submitting ? 'Signing in...' : 'Login'}</span>
          </button>
        </form>

        <div className="admin-login-back">
          <a href="/" className="admin-login-back-link">
            <ArrowLeft size={14} />
            <span>Back to Website</span>
          </a>
        </div>
      </div>
    </div>
  );
}
