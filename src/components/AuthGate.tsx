import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Mail,
  MessageSquare,
  ShieldCheck,
} from 'lucide-react';
import type { AuthConfigStatus, AuthSessionResponse } from '../types/auth';
import { fetchAuthConfig, requestOtpCode, verifyOtpCode } from '../services/authApi';
import { GoogleSignInButton } from './GoogleSignInButton';

interface AuthGateProps {
  isLoggingInGoogle: boolean;
  googleAuthError: string | null;
  onGoogleSignIn: () => void;
  onOtpVerified: (session: AuthSessionResponse) => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  isLoggingInGoogle,
  googleAuthError,
  onGoogleSignIn,
  onOtpVerified,
}) => {
  const [config, setConfig] = useState<AuthConfigStatus | null>(null);
  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpStep, setOtpStep] = useState<'email' | 'code'>('email');
  const [isRequestingOtp, setIsRequestingOtp] = useState(false);
  const [isVerifyingOtp, setIsVerifyingOtp] = useState(false);
  const [otpNotice, setOtpNotice] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchAuthConfig()
      .then((cfg) => {
        if (active) setConfig(cfg);
      })
      .catch(() => {
        // Non-blocking: form still surfaces clear server responses on submit
      });
    return () => {
      active = false;
    };
  }, []);

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      setOtpError('Please enter your authorized Viewer email address.');
      return;
    }

    setIsRequestingOtp(true);
    setOtpError(null);
    setOtpNotice(null);
    try {
      const res = await requestOtpCode(trimmed);
      setOtpNotice(res.message);
      setOtpStep('code');
      setOtpCode('');
    } catch (err) {
      setOtpError(err instanceof Error ? err.message : 'Unable to send verification code.');
    } finally {
      setIsRequestingOtp(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = otpCode.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(cleaned)) {
      setOtpError('Please enter the 6-digit verification code sent to your email.');
      return;
    }

    setIsVerifyingOtp(true);
    setOtpError(null);
    try {
      const session = await verifyOtpCode(email.trim(), cleaned);
      onOtpVerified(session);
    } catch (err) {
      setOtpError(err instanceof Error ? err.message : 'Invalid or expired verification code.');
    } finally {
      setIsVerifyingOtp(false);
    }
  };

  return (
    <div className="flex flex-1 items-center justify-center px-6 py-10">
      <div className="w-full max-w-4xl space-y-6">
        <div className="text-center">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900">
            Sign in to LedgerSync
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">
            Access is governed by your assigned role in <span className="font-medium text-slate-800">AI_Chatbot_Users</span>.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          {/* Viewer Access — Email OTP (AI Chatbot Only) */}
          <section className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-6">
            <div>
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-md bg-teal-50 text-teal-700">
                  <MessageSquare className="h-4.5 w-4.5" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    AI Chatbot Viewer
                  </h2>
                  <p className="text-xs text-slate-500">Email OTP · No Google sign-in required</p>
                </div>
              </div>

              <p className="mt-3 text-xs leading-relaxed text-slate-600">
                For users listed with role <span className="font-medium text-slate-800">Viewer</span> and mode{' '}
                <span className="font-medium text-slate-800">OTP</span>. Opens read-only access to the AI Chatbot and analytics dashboard only.
              </p>

              {config && !config.otpEnabled && (
                <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                  <div className="font-medium">Server setup needed for OTP sign-in</div>
                  <p className="mt-1 leading-relaxed text-amber-800">
                    {!config.serviceAccountConfigured && !config.otpMailerConfigured
                      ? 'Configure GOOGLE_SERVICE_ACCOUNT_JSON and email delivery (RESEND_API_KEY or SMTP credentials) in Secrets to enable Viewer OTP.'
                      : !config.serviceAccountConfigured
                        ? config.serviceAccountReason ||
                          'Configure GOOGLE_SERVICE_ACCOUNT_JSON in Secrets and share AI_Chatbot_Users, Expense_Ledger, and Bank_Ledger with the service account as Viewer.'
                        : 'Configure email delivery (RESEND_API_KEY + OTP_FROM_EMAIL or SMTP_HOST/SMTP_USER/SMTP_PASS) in Secrets to send OTP codes.'}
                  </p>
                </div>
              )}

              {otpError && (
                <div className="mt-4 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{otpError}</span>
                </div>
              )}

              {otpNotice && (
                <div className="mt-4 flex items-start gap-2 rounded-md border border-teal-200 bg-teal-50 px-3 py-2.5 text-xs text-teal-900">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" aria-hidden="true" />
                  <span>{otpNotice}</span>
                </div>
              )}

              {otpStep === 'email' ? (
                <form onSubmit={handleRequestOtp} className="mt-5 space-y-3">
                  <div>
                    <label
                      htmlFor="otp-email-input"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Authorized Email Address
                    </label>
                    <div className="relative mt-1.5">
                      <Mail
                        className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
                        aria-hidden="true"
                      />
                      <input
                        id="otp-email-input"
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="viewer@example.com"
                        className="w-full rounded-md border border-slate-300 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isRequestingOtp}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isRequestingOtp ? 'Sending Code...' : 'Send 6-Digit OTP Code'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleVerifyOtp} className="mt-5 space-y-3">
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span>
                      Code sent to <span className="font-medium text-slate-900">{email.trim()}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setOtpStep('email');
                        setOtpCode('');
                        setOtpError(null);
                        setOtpNotice(null);
                      }}
                      className="inline-flex items-center gap-1 font-medium text-teal-700 hover:underline"
                    >
                      <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                      Change email
                    </button>
                  </div>

                  <div>
                    <label
                      htmlFor="otp-code-input"
                      className="block text-xs font-medium text-slate-700"
                    >
                      6-Digit Verification Code
                    </label>
                    <div className="relative mt-1.5">
                      <KeyRound
                        className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
                        aria-hidden="true"
                      />
                      <input
                        id="otp-code-input"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        required
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
                        placeholder="123456"
                        className="w-full rounded-md border border-slate-300 bg-white py-2 pr-3 pl-9 font-mono text-base tracking-[0.25em] text-slate-900 placeholder:tracking-normal placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isVerifyingOtp || otpCode.length !== 6}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isVerifyingOtp ? 'Verifying...' : 'Verify & Open AI Chatbot'}
                  </button>

                  <button
                    type="button"
                    disabled={isRequestingOtp}
                    onClick={handleRequestOtp}
                    className="w-full text-center text-xs font-medium text-slate-600 hover:text-slate-900 disabled:opacity-50"
                  >
                    {isRequestingOtp ? 'Resending...' : 'Resend verification code'}
                  </button>
                </form>
              )}
            </div>

            <div className="mt-5 border-t border-slate-100 pt-3 text-[11px] text-slate-500">
              Ledger and reconciliation tabs are hidden and blocked for Viewer sessions.
            </div>
          </section>

          {/* Admin Access — Google Sign-In */}
          <section className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-6">
            <div>
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-md bg-slate-100 text-slate-800">
                  <ShieldCheck className="h-4.5 w-4.5" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    Administrator
                  </h2>
                  <p className="text-xs text-slate-500">Google Sign-In · Full Workspace Access</p>
                </div>
              </div>

              <p className="mt-3 text-xs leading-relaxed text-slate-600">
                For users listed with role <span className="font-medium text-slate-800">Admin</span> and mode{' '}
                <span className="font-medium text-slate-800">Google sign-in</span>. Grants full access to Bank Statements, Expense Ledger, Check Ledger, Amazon Ledger, Reconciliation, and AI Chatbot.
              </p>

              {googleAuthError && (
                <div className="mt-4 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{googleAuthError}</span>
                </div>
              )}

              <div className="mt-6">
                <GoogleSignInButton
                  onClick={onGoogleSignIn}
                  isLoading={isLoggingInGoogle}
                  label="Sign in with Google (Admin)"
                />
              </div>
            </div>

            <div className="mt-5 border-t border-slate-100 pt-3 text-[11px] text-slate-500">
              Google accounts are verified against the Admin allowlist in AI_Chatbot_Users.
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
