import { ArrowRight, Brain, Lock, MessageSquare, Shield } from 'lucide-react';
import { motion } from 'framer-motion';
import { MagneticButton, TiltGlassCard } from './MotionPrimitives';

interface FrontpageProps {
  onCustomerSignIn: () => void;
  onGoToAdminLogin: () => void;
  onEnterCustomerPortal: () => void;
  onEnterAdminDashboard: () => void;
  signedInEmail?: string | null;
  isAdmin: boolean;
  authBusy: boolean;
  authError?: string | null;
}

export function Frontpage({
  onCustomerSignIn,
  onGoToAdminLogin,
  onEnterCustomerPortal,
  onEnterAdminDashboard,
  signedInEmail,
  isAdmin,
  authBusy,
  authError,
}: FrontpageProps) {
  return (
    <div className="relative z-10 flex min-h-screen flex-col">
      {/* Clean 3-Zone Top Bar */}
      <header className="sticky top-0 z-20 border-b border-white/[0.06] bg-[#07090e]/70 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-[1200px] items-center justify-between gap-8 px-6 lg:px-10">
          <span className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <span
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/15 chrome-surface-dark"
              aria-hidden="true"
            >
              <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
                <defs>
                  <linearGradient id="fpChrome" x1="0" y1="0" x2="20" y2="20">
                    <stop offset="0%" stopColor="#FFFFFF" />
                    <stop offset="50%" stopColor="#CBD5E1" />
                    <stop offset="100%" stopColor="#64748B" />
                  </linearGradient>
                </defs>
                <path
                  d="M4 14.5V5.5L10 11L16 5.5V14.5"
                  stroke="url(#fpChrome)"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="10" cy="4.2" r="1.4" fill="url(#fpChrome)" />
              </svg>
            </span>
            <span className="font-display text-[17px] font-semibold tracking-tight chrome-text">
              MemoraCX
            </span>
          </span>

          <nav className="hidden md:flex items-center gap-7 text-sm text-[#94a3b8]">
            <a
              href="#capabilities"
              className="transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              Capabilities
            </a>
            <a
              href="#access"
              className="transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              Portals
            </a>
            <button
              type="button"
              onClick={onGoToAdminLogin}
              className="chrome-focus transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              Admin login
            </button>
          </nav>

          <MagneticButton
            variant="chrome"
            onClick={signedInEmail ? onEnterCustomerPortal : onCustomerSignIn}
            disabled={authBusy}
            className="rounded-lg px-4 py-1.5 text-xs sm:text-sm"
          >
            {signedInEmail ? 'My portal' : 'Customer sign in'}
          </MagneticButton>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto flex w-full max-w-[1200px] flex-1 flex-col justify-center px-6 py-16 lg:px-10 lg:py-24">
        <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-12">
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            className="lg:col-span-7"
          >
            <p className="text-xs font-medium text-[#8b9ab1]">
              AI customer support · Long-term memory platform
            </p>
            <h1 className="mt-4 font-display text-4xl font-semibold leading-[1.08] tracking-tight chrome-text sm:text-5xl lg:text-[56px]">
              Support that remembers every customer.
            </h1>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-[#96a4b9]">
              MemoraCX pairs fast inference with isolated customer memory banks so
              every conversation continues with verified preferences, order context,
              and prior resolutions.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-4">
              {signedInEmail ? (
                <>
                  <MagneticButton
                    variant="chrome"
                    onClick={onEnterCustomerPortal}
                    className="rounded-xl px-5 py-2.5"
                  >
                    Open customer portal
                    <ArrowRight className="h-4 w-4" />
                  </MagneticButton>
                  {isAdmin && (
                    <MagneticButton
                      variant="glass"
                      onClick={onEnterAdminDashboard}
                      className="rounded-xl px-5 py-2.5"
                    >
                      <Shield className="h-4 w-4" />
                      Admin dashboard
                    </MagneticButton>
                  )}
                </>
              ) : (
                <>
                  <MagneticButton
                    variant="chrome"
                    onClick={onCustomerSignIn}
                    disabled={authBusy}
                    className="rounded-xl px-5 py-2.5"
                  >
                    {authBusy ? 'Signing in...' : 'Continue as customer'}
                    <ArrowRight className="h-4 w-4" />
                  </MagneticButton>
                  <button
                    type="button"
                    onClick={onGoToAdminLogin}
                    className="chrome-focus inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium text-[#a3b0c4] transition-colors hover:bg-white/[0.04] hover:text-white"
                  >
                    <Shield className="h-4 w-4" />
                    Administrator sign in
                  </button>
                </>
              )}
            </div>

            {authError && (
              <p className="mt-4 text-xs text-[#fca5a5]" role="alert">
                {authError}
              </p>
            )}
          </motion.div>

          {/* Dedicated Role Access Card */}
          <motion.div
            id="access"
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.08, duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            className="lg:col-span-5"
          >
            <TiltGlassCard elevated className="p-7 space-y-6" maxTilt={2.5}>
              <div>
                <h2 className="font-display text-lg font-semibold text-white">
                  Customer portal sign in
                </h2>
                <p className="mt-1.5 text-sm text-[#8d9cb2]">
                  Access your private support threads and saved account preferences.
                  Administrator controls are strictly separated.
                </p>
              </div>

              <button
                type="button"
                onClick={signedInEmail ? onEnterCustomerPortal : onCustomerSignIn}
                disabled={authBusy}
                className="chrome-focus chrome-surface flex w-full items-center justify-center gap-2.5 rounded-xl px-4 py-2.5 text-sm font-medium transition-opacity hover:brightness-105 disabled:opacity-60"
              >
                <span>
                  {signedInEmail
                    ? `Continue as ${signedInEmail}`
                    : authBusy
                      ? 'Opening Google sign in...'
                      : 'Sign in with Google'}
                </span>
              </button>

              <div className="border-t border-white/[0.07] pt-5 flex items-center justify-between gap-3">
                <span className="text-xs text-[#7c8ba2]">
                  Staff or system administrator?
                </span>
                <button
                  type="button"
                  onClick={onGoToAdminLogin}
                  className="chrome-focus text-xs font-medium text-[#dce3ee] underline decoration-white/25 underline-offset-4 hover:text-white whitespace-nowrap shrink-0"
                >
                  Admin portal →
                </button>
              </div>
            </TiltGlassCard>
          </motion.div>
        </div>

        {/* Simple 3-Column Capabilities Row */}
        <section
          id="capabilities"
          className="mt-20 grid grid-cols-1 gap-5 md:grid-cols-3"
        >
          {[
            {
              icon: MessageSquare,
              title: 'Private support threads',
              copy: 'Customers chat with MemoraCX in an isolated portal backed by Cloud Firestore subcollections.',
            },
            {
              icon: Brain,
              title: 'Customer memory banks',
              copy: 'Durable facts, order numbers, and preferences stay structured per account for fast recall.',
            },
            {
              icon: Lock,
              title: 'Separate role-based access',
              copy: 'Firestore security rules isolate customer records from administrator controls, health logs, and AI settings.',
            },
          ].map((feat) => {
            const Icon = feat.icon;
            return (
              <TiltGlassCard key={feat.title} className="p-6" maxTilt={2.5}>
                <Icon className="h-5 w-5 text-[#dce3ee]" />
                <h3 className="mt-4 font-display text-base font-semibold text-[#f1f5f9]">
                  {feat.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-[#8f9eb4]">
                  {feat.copy}
                </p>
              </TiltGlassCard>
            );
          })}
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-white/[0.06]">
        <div className="mx-auto flex w-full max-w-[1200px] items-center justify-between gap-4 px-6 py-5 text-xs text-[#738299] lg:px-10">
          <span>MemoraCX · Customer Support &amp; Memory Platform</span>
          <button
            type="button"
            onClick={onGoToAdminLogin}
            className="chrome-focus transition-colors hover:text-[#dce3ee]"
          >
            Administrator console
          </button>
        </div>
      </footer>
    </div>
  );
}
