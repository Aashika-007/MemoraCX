import { ArrowLeft, Shield, ShieldAlert } from 'lucide-react';
import { motion } from 'framer-motion';
import { MagneticButton, TiltGlassCard } from './MotionPrimitives';

interface AdminLoginViewProps {
  onAdminSignIn: () => void;
  onBackToFrontpage: () => void;
  onOpenCustomerPortal: () => void;
  onSignOut: () => void;
  signedInEmail?: string | null;
  isAdmin: boolean;
  authBusy: boolean;
  authError?: string | null;
}

export function AdminLoginView({
  onAdminSignIn,
  onBackToFrontpage,
  onOpenCustomerPortal,
  onSignOut,
  signedInEmail,
  isAdmin,
  authBusy,
  authError,
}: AdminLoginViewProps) {
  const deniedCustomer = Boolean(signedInEmail && !isAdmin);

  return (
    <div className="relative z-10 flex min-h-screen flex-col items-center justify-center px-5 py-12">
      <div className="w-full max-w-md">
        <button
          type="button"
          onClick={onBackToFrontpage}
          className="chrome-focus mb-6 inline-flex items-center gap-2 text-xs font-medium text-[#8d9cb2] transition-colors hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to frontpage
        </button>

        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
        >
          <TiltGlassCard elevated className="p-8" maxTilt={2}>
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/15 chrome-surface-dark text-[#f1f5f9]">
              {deniedCustomer ? (
                <ShieldAlert className="h-5 w-5 text-[#fca5a5]" />
              ) : (
                <Shield className="h-5 w-5" />
              )}
            </div>

            {deniedCustomer ? (
              <div className="mt-5 space-y-4">
                <div>
                  <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
                    Administrator access required
                  </h1>
                  <p className="mt-2 text-sm leading-relaxed text-[#95a3b8]">
                    You are currently signed in as{' '}
                    <span className="font-mono text-xs text-[#e2e8f0]">
                      {signedInEmail}
                    </span>
                    , which has customer-level access only. Dashboard controls,
                    memory banks, and AI configuration require an authorized
                    administrator account.
                  </p>
                </div>

                <div className="flex flex-col gap-2.5 pt-2">
                  <MagneticButton
                    variant="chrome"
                    onClick={onOpenCustomerPortal}
                    className="w-full rounded-xl py-2.5"
                  >
                    Go to customer portal
                  </MagneticButton>
                  <button
                    type="button"
                    onClick={onSignOut}
                    className="chrome-focus w-full rounded-xl border border-white/10 py-2.5 text-sm font-medium text-[#cbd5e1] transition-colors hover:bg-white/[0.05] hover:text-white"
                  >
                    Sign out and switch account
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-5 space-y-5">
                <div>
                  <p className="text-xs font-medium text-[#8b9ab1]">
                    MemoraCX · Restricted console
                  </p>
                  <h1 className="mt-1.5 font-display text-2xl font-semibold tracking-tight chrome-text">
                    Administrator sign in
                  </h1>
                  <p className="mt-2 text-sm leading-relaxed text-[#95a3b8]">
                    Sign in with a verified administrator Google account to monitor
                    customers, conversations, Hindsight memory banks, system health,
                    and Groq AI settings.
                  </p>
                </div>

                <MagneticButton
                  variant="chrome"
                  onClick={onAdminSignIn}
                  disabled={authBusy}
                  className="w-full rounded-xl py-2.5"
                >
                  {authBusy ? 'Verifying administrator...' : 'Sign in with Google'}
                </MagneticButton>

                {authError && (
                  <p className="text-xs text-[#fca5a5]" role="alert">
                    {authError}
                  </p>
                )}

                <div className="border-t border-white/[0.07] pt-4 text-xs leading-relaxed text-[#74839a]">
                  Role verification is enforced by Cloud Firestore security rules
                  via the trusted <span className="font-mono text-[#a4b2c6]">admins</span>{' '}
                  collection and verified owner email check.
                </div>
              </div>
            )}
          </TiltGlassCard>
        </motion.div>
      </div>
    </div>
  );
}
