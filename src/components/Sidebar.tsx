import {
  BarChart3,
  BookOpen,
  Brain,
  LayoutGrid,
  LogOut,
  MessageSquare,
  RotateCcw,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { motion } from 'framer-motion';
import type { NavSection } from '../types/memoracx';

interface SidebarProps {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  compressed: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onResetWorkspace: () => void;
  onSignOut: () => void;
  onBackToFrontpage: () => void;
  adminEmail?: string | null;
  counts: {
    memories: number;
    knowledgeDocs: number;
    openConversations: number;
    customers: number;
    openAlerts: number;
  };
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: typeof LayoutGrid;
}> = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'conversations', label: 'Conversations', icon: MessageSquare },
  { id: 'knowledge', label: 'Knowledge Base', icon: BookOpen },
  { id: 'memory', label: 'Memory Center', icon: Brain },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'settings', label: 'AI & System', icon: Settings },
];

export function Sidebar({
  active,
  onSelect,
  compressed,
  mobileOpen,
  onCloseMobile,
  onResetWorkspace,
  onSignOut,
  onBackToFrontpage,
  adminEmail,
  counts,
}: SidebarProps) {
  const getCount = (id: NavSection): number | null => {
    if (id === 'memory') return counts.memories;
    if (id === 'knowledge') return counts.knowledgeDocs;
    if (id === 'conversations') return counts.openConversations;
    if (id === 'customers') return counts.customers;
    if (id === 'settings' && counts.openAlerts > 0) return counts.openAlerts;
    return null;
  };

  const renderRailContent = (isMobile = false) => (
    <div className="flex h-full flex-col justify-between">
      <div>
        {/* Brand Header */}
        <div
          className={`flex items-center justify-between border-b border-white/[0.06] px-5 transition-[height] duration-300 ease-out ${
            compressed && !isMobile ? 'h-14' : 'h-16'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              onSelect('overview');
              if (isMobile) onCloseMobile();
            }}
            className="chrome-focus flex items-center gap-2.5 rounded-lg text-left"
          >
            <span
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/15 chrome-surface-dark"
              aria-hidden="true"
            >
              <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
                <defs>
                  <linearGradient id="brandChrome" x1="0" y1="0" x2="20" y2="20">
                    <stop offset="0%" stopColor="#FFFFFF" />
                    <stop offset="50%" stopColor="#CBD5E1" />
                    <stop offset="100%" stopColor="#64748B" />
                  </linearGradient>
                </defs>
                <path
                  d="M4 14.5V5.5L10 11L16 5.5V14.5"
                  stroke="url(#brandChrome)"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="10" cy="4.2" r="1.4" fill="url(#brandChrome)" />
              </svg>
            </span>
            <span className="font-display text-[16px] font-semibold tracking-tight chrome-text whitespace-nowrap shrink-0">
              MemoraCX
            </span>
          </button>

          {isMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation"
              className="chrome-focus rounded-lg p-1.5 text-[#94a3b8] hover:bg-white/[0.06] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Navigation Links */}
        <nav aria-label="Admin navigation" className="mt-5 space-y-1 px-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = active === item.id;
            const count = getCount(item.id);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelect(item.id);
                  if (isMobile) onCloseMobile();
                }}
                aria-current={isActive ? 'page' : undefined}
                className={`chrome-focus group relative flex w-full items-center justify-between rounded-lg px-3 py-2 text-[13.5px] font-medium transition-colors duration-150 whitespace-nowrap ${
                  isActive
                    ? 'text-white'
                    : 'text-[#8e9cb2] hover:bg-white/[0.035] hover:text-[#e2e8f0]'
                }`}
              >
                {isActive && (
                  <motion.span
                    layoutId={isMobile ? 'navActiveMobile' : 'navActiveDesktop'}
                    transition={{ type: 'spring', stiffness: 380, damping: 32 }}
                    className="absolute inset-0 rounded-lg border border-white/12 chrome-surface-dark"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10 flex items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 transition-colors duration-150 ${
                      isActive
                        ? 'text-[#f1f5f9]'
                        : 'text-[#66748b] group-hover:text-[#cbd5e1]'
                    }`}
                  />
                  <span>{item.label}</span>
                </span>
                {count !== null && (
                  <span
                    className={`relative z-10 font-mono text-[11px] tabular ${
                      item.id === 'settings'
                        ? 'text-[#fcd34d]'
                        : isActive
                          ? 'text-[#cbd5e1]'
                          : 'text-[#5e6c82]'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Admin Identity & Session Controls */}
      <div className="border-t border-white/[0.06] px-3 py-3.5 space-y-1">
        {adminEmail && (
          <div className="px-3 pb-2">
            <div className="text-[11px] font-medium text-[#cbd5e1]">Administrator</div>
            <div className="truncate font-mono text-[11px] text-[#75849a]">
              {adminEmail}
            </div>
          </div>
        )}
        <button
          type="button"
          onClick={onBackToFrontpage}
          className="chrome-focus flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-xs font-medium text-[#8b99af] transition-colors hover:bg-white/[0.04] hover:text-white whitespace-nowrap"
        >
          Frontpage
        </button>
        <button
          type="button"
          onClick={onResetWorkspace}
          className="chrome-focus flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-xs font-medium text-[#8b99af] transition-colors hover:bg-white/[0.04] hover:text-white whitespace-nowrap"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Refresh live data
        </button>
        <button
          type="button"
          onClick={onSignOut}
          className="chrome-focus flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-xs font-medium text-[#9aa8bd] transition-colors hover:bg-white/[0.04] hover:text-[#fca5a5] whitespace-nowrap"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <>
      <aside
        className={`hidden lg:block fixed left-0 top-0 bottom-0 z-30 border-r border-white/[0.07] bg-[#080a0f]/75 backdrop-blur-xl transition-[width] duration-300 ease-out will-change-transform ${
          compressed ? 'w-[216px]' : 'w-[232px]'
        }`}
      >
        {renderRailContent(false)}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onCloseMobile}
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
          />
          <motion.aside
            initial={{ x: -264, opacity: 0.6 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: -264, opacity: 0.6 }}
            transition={{ type: 'spring', stiffness: 360, damping: 34 }}
            className="glass-panel-elevated absolute left-0 top-0 bottom-0 w-[256px] border-r border-white/10"
          >
            {renderRailContent(true)}
          </motion.aside>
        </div>
      )}
    </>
  );
}
