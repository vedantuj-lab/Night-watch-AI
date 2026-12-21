import { Activity, ArrowLeft } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

type AuthMode = 'login' | 'register' | 'forgot' | 'reset';

export function AuthPage({
  initialMode = 'login',
  onBackToLanding,
}: {
  initialMode?: 'login' | 'register';
  onBackToLanding: () => void;
}) {
  const { login, register } = useAuth();
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);

    try {
      if (mode === 'login') {
        await login(email, password);
      } else if (mode === 'register') {
        await register(name, email, password);
      } else if (mode === 'forgot') {
        const res = await apiRequest<{
          message: string;
          developmentResetToken?: string;
        }>('/api/auth/forgot-password', {
          method: 'POST',
          body: JSON.stringify({ email }),
        });
        if (res.developmentResetToken) {
          setResetToken(res.developmentResetToken);
          setNotice(
            `${res.message} Preview reset token pre-filled below so you can complete the password reset flow.`,
          );
          setMode('reset');
        } else {
          setNotice(res.message);
        }
      } else if (mode === 'reset') {
        const res = await apiRequest<{ message: string }>('/api/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({ token: resetToken, newPassword }),
        });
        setNotice(res.message);
        setPassword('');
        setMode('login');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication request failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#090B0E] px-4 py-10 text-slate-100 flex flex-col justify-center">
      <div className="mx-auto w-full max-w-md space-y-6">
        <button
          type="button"
          onClick={onBackToLanding}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-200 transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to NightWatch AI
        </button>

        <div className="rounded-lg border border-[#222833] bg-[#111419] p-6 sm:p-8">
          <div className="flex items-center gap-2.5">
            <Activity className="h-5 w-5 text-emerald-400" aria-hidden="true" />
            <span className="font-display text-lg font-bold text-slate-100">NightWatch AI</span>
          </div>

          <h1 className="mt-5 font-display text-xl font-semibold text-slate-100">
            {mode === 'login' && 'Sign in to your engineering console'}
            {mode === 'register' && 'Create your NightWatch AI account'}
            {mode === 'forgot' && 'Reset your password'}
            {mode === 'reset' && 'Set a new password'}
          </h1>

          {/* Mode Tabs for Login / Register */}
          {(mode === 'login' || mode === 'register') && (
            <div className="mt-5 grid grid-cols-2 gap-1 rounded-md bg-[#090B0E] p-1 border border-[#222833]">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`rounded py-1.5 text-xs font-medium transition-colors ${
                  mode === 'login'
                    ? 'bg-[#161A21] text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`rounded py-1.5 text-xs font-medium transition-colors ${
                  mode === 'register'
                    ? 'bg-[#161A21] text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Register
              </button>
            </div>
          )}

          {error ? (
            <div
              role="alert"
              className="mt-4 rounded-md border border-rose-500/30 bg-rose-950/30 px-3 py-2.5 text-xs text-rose-200"
            >
              {error}
            </div>
          ) : null}

          {notice ? (
            <div className="mt-4 rounded-md border border-emerald-500/30 bg-emerald-950/30 px-3 py-2.5 text-xs text-emerald-200">
              {notice}
            </div>
          ) : null}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {mode === 'register' && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-medium text-slate-300">
                  Full Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            {(mode === 'login' || mode === 'register' || mode === 'forgot') && (
              <div>
                <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300">
                  Work Email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="engineer@company.com"
                  className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            {(mode === 'login' || mode === 'register') && (
              <div>
                <div className="flex items-center justify-between">
                  <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300">
                    Password
                  </label>
                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => {
                        setMode('forgot');
                        setError(null);
                      }}
                      className="text-xs text-emerald-400 hover:text-emerald-300"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={mode === 'register' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Enter password'}
                  className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            {mode === 'reset' && (
              <>
                <div>
                  <label htmlFor="reset-token" className="block text-xs font-medium text-slate-300">
                    Reset Token
                  </label>
                  <input
                    id="reset-token"
                    type="text"
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="new-password" className="block text-xs font-medium text-slate-300">
                    New Password
                  </label>
                  <input
                    id="new-password"
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-md bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-60 transition-colors"
            >
              {submitting
                ? 'Please wait...'
                : mode === 'login'
                  ? 'Sign In'
                  : mode === 'register'
                    ? 'Create Account'
                    : mode === 'forgot'
                      ? 'Send Reset Instructions'
                      : 'Update Password'}
            </button>
          </form>

          {(mode === 'forgot' || mode === 'reset') && (
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className="mt-4 w-full text-center text-xs text-slate-400 hover:text-slate-200"
            >
              Return to sign in
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
