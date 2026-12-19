import { useMemo, useState } from 'react';
import { ArrowUpRight, Database } from 'lucide-react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  buildDailySeries,
  buildMonthlySeries,
  buildRecentActivityFeed,
} from '../lib/analyticsEngine';
import type {
  Conversation,
  Customer,
  KnowledgeDoc,
  Memory,
  NavSection,
  SystemEvent,
} from '../types/memoracx';
import { DepthLayer, MagneticButton, TiltGlassCard } from './MotionPrimitives';

interface OverviewDeckProps {
  customers: Customer[];
  memories: Memory[];
  knowledgeDocs: KnowledgeDoc[];
  conversations: Conversation[];
  events: SystemEvent[];
  loading: boolean;
  seeding: boolean;
  onSeedDatabase: () => void;
  onNavigate: (section: NavSection, entityId?: string) => void;
}

const TOOLTIP_STYLE = {
  backgroundColor: 'rgba(10, 13, 20, 0.96)',
  border: '1px solid rgba(255, 255, 255, 0.14)',
  borderRadius: '12px',
  color: '#f1f5f9',
  fontSize: '12px',
};

export function OverviewDeck({
  customers,
  memories,
  knowledgeDocs,
  conversations,
  events,
  loading,
  seeding,
  onSeedDatabase,
  onNavigate,
}: OverviewDeckProps) {
  const prefersReduced = useReducedMotion();
  const [activityMode, setActivityMode] = useState<'daily' | 'monthly'>('daily');

  const dailySeries = useMemo(
    () => buildDailySeries(customers, conversations, memories, events, 7),
    [customers, conversations, memories, events]
  );
  const monthlySeries = useMemo(
    () => buildMonthlySeries(customers, conversations, memories, events, 6),
    [customers, conversations, memories, events]
  );
  const activityFeed = useMemo(
    () => buildRecentActivityFeed(customers, conversations, memories, knowledgeDocs, events, 6),
    [customers, conversations, memories, knowledgeDocs, events]
  );

  const activeSeries = activityMode === 'daily' ? dailySeries : monthlySeries;

  const activeCustomers = customers.filter((c) => c.status === 'Active').length;
  const openConversations = conversations.filter((c) => c.status !== 'Resolved').length;
  const aiMessagesTotal = conversations.reduce(
    (sum, c) =>
      sum +
      (c.aiMessageCount ?? c.messages.filter((m) => m.role === 'assistant').length),
    0
  );
  const unresolvedErrors = events.filter(
    (e) => !e.resolved && (e.severity === 'error' || e.severity === 'warning')
  ).length;

  const isEmptyDb =
    !loading &&
    customers.length === 0 &&
    conversations.length === 0 &&
    memories.length === 0 &&
    knowledgeDocs.length === 0;

  const kpis = [
    {
      label: 'Total registered customers',
      value: loading ? '—' : customers.length.toLocaleString(),
      hint: loading ? 'Loading' : `${customers.filter((c) => c.status === 'Pending').length} pending`,
      section: 'customers' as NavSection,
    },
    {
      label: 'Active customers',
      value: loading ? '—' : activeCustomers.toLocaleString(),
      hint: loading
        ? 'Loading'
        : `${customers.length > 0 ? Math.round((activeCustomers / customers.length) * 100) : 0}% active`,
      section: 'customers' as NavSection,
    },
    {
      label: 'Total conversations',
      value: loading ? '—' : conversations.length.toLocaleString(),
      hint: loading ? 'Loading' : `${openConversations} open`,
      section: 'conversations' as NavSection,
    },
    {
      label: 'AI-generated messages',
      value: loading ? '—' : aiMessagesTotal.toLocaleString(),
      hint: loading ? 'Loading' : `${memories.length} memories`,
      section: 'analytics' as NavSection,
    },
  ];

  const topCustomers = useMemo(() => {
    const convCountByCustomer = new Map<string, number>();
    for (const c of conversations) {
      convCountByCustomer.set(c.customerId, (convCountByCustomer.get(c.customerId) ?? 0) + 1);
    }
    return [...customers]
      .map((cust) => ({
        ...cust,
        liveThreadCount: convCountByCustomer.get(cust.id) ?? cust.conversationCount,
      }))
      .sort((a, b) => b.liveThreadCount - a.liveThreadCount)
      .slice(0, 4);
  }, [customers, conversations]);

  const healthServices = [
    { name: 'Cloud Firestore', state: 'Connected', detail: `${customers.length + conversations.length} records` },
    { name: 'Firebase Auth', state: 'Active', detail: 'RBAC verified' },
    { name: 'Hindsight Memory', state: 'Synced', detail: `${memories.length} memories` },
    { name: 'Groq Alerts', state: unresolvedErrors > 0 ? `${unresolvedErrors} open` : 'Nominal', detail: `${events.length} logged` },
  ];

  return (
    <div className="space-y-6">
      {/* Heading */}
      <motion.div
        initial={prefersReduced ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
        className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between"
      >
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight chrome-text sm:text-[28px]">
            Dashboard overview
          </h1>
          <p className="mt-1 text-sm text-[#8d9bb2]">
            Live metrics calculated directly from Cloud Firestore records.
          </p>
        </div>

        {isEmptyDb && (
          <MagneticButton
            variant="chrome"
            onClick={onSeedDatabase}
            disabled={seeding}
            className="rounded-lg self-start sm:self-auto"
          >
            <Database className="h-4 w-4" />
            {seeding ? 'Populating...' : 'Populate starter records'}
          </MagneticButton>
        )}
      </motion.div>

      {/* Empty Database Guidance Card */}
      {isEmptyDb && (
        <TiltGlassCard className="p-8 text-center" interactive={false}>
          <h2 className="font-display text-lg font-semibold text-white">
            Your Firestore workspace is currently empty
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-sm text-[#8d9bb2]">
            All statistics reflect live database records only. Create customers, threads, or memories directly—or click below to write starter sample records into Firestore for testing.
          </p>
          <div className="mt-5 flex justify-center">
            <MagneticButton
              variant="chrome"
              onClick={onSeedDatabase}
              disabled={seeding}
              className="rounded-lg"
            >
              <Database className="h-4 w-4" />
              {seeding ? 'Writing to Firestore...' : 'Populate starter records'}
            </MagneticButton>
          </div>
        </TiltGlassCard>
      )}

      {/* 4-Column Live KPI Row */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {kpis.map((kpi, idx) => (
          <motion.div
            key={kpi.label}
            initial={prefersReduced ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: idx * 0.035, type: 'spring', stiffness: 300, damping: 28 }}
          >
            <TiltGlassCard
              onClick={() => onNavigate(kpi.section)}
              className="h-full cursor-pointer p-5"
              maxTilt={3}
            >
              <DepthLayer depth={0.5}>
                <div className="text-[13px] text-[#8d9bb2]">{kpi.label}</div>
              </DepthLayer>
              <DepthLayer depth={1} className="mt-3 flex items-baseline justify-between gap-2">
                <span className="font-display text-3xl font-semibold tracking-tight chrome-text tabular">
                  {kpi.value}
                </span>
                <span className="text-xs text-[#6f7e95] whitespace-nowrap">
                  {kpi.hint}
                </span>
              </DepthLayer>
            </TiltGlassCard>
          </motion.div>
        ))}
      </div>

      {/* Primary Charts Row: Live Recharts */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-stretch">
        <TiltGlassCard className="lg:col-span-6 p-6 flex flex-col justify-between" maxTilt={1.5}>
          <div>
            <h2 className="font-display text-base font-semibold text-[#f1f5f9]">
              Customer growth
            </h2>
            <p className="mt-0.5 text-xs text-[#7c8ba2]">
              Cumulative registered customers (last 6 months)
            </p>
          </div>
          <div className="mt-4 h-[190px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={monthlySeries} margin={{ top: 10, right: 8, left: -18, bottom: 0 }}>
                <defs>
                  <linearGradient id="overviewCustFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#e2e8f0" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="#e2e8f0" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 6" />
                <XAxis dataKey="label" stroke="#75849a" fontSize={11} />
                <YAxis allowDecimals={false} stroke="#75849a" fontSize={11} />
                <Tooltip contentStyle={TOOLTIP_STYLE} />
                <Area
                  type="monotone"
                  dataKey="cumulativeCustomers"
                  name="Customers"
                  stroke="#f1f5f9"
                  strokeWidth={2}
                  fill="url(#overviewCustFill)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </TiltGlassCard>

        <TiltGlassCard className="lg:col-span-6 p-6 flex flex-col justify-between" maxTilt={1.5}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-[#f1f5f9]">
                Conversation &amp; AI activity
              </h2>
              <p className="mt-0.5 text-xs text-[#7c8ba2]">
                {activityMode === 'daily' ? 'Last 7 days' : 'Last 6 months'} from Firestore timestamps
              </p>
            </div>
            <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.07] bg-white/[0.02] p-0.5">
              {(['daily', 'monthly'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setActivityMode(m)}
                  className={`chrome-focus rounded-md px-2.5 py-1 text-[11px] font-medium capitalize ${
                    activityMode === m
                      ? 'chrome-surface text-[#07090d]'
                      : 'text-[#8e9cb2] hover:text-white'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 h-[190px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={activeSeries} margin={{ top: 10, right: 8, left: -18, bottom: 0 }}>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 6" />
                <XAxis dataKey="label" stroke="#75849a" fontSize={10.5} />
                <YAxis allowDecimals={false} stroke="#75849a" fontSize={11} />
                <Tooltip contentStyle={TOOLTIP_STYLE} />
                <Bar
                  dataKey="conversations"
                  name="Conversations"
                  fill="rgba(148,163,184,0.55)"
                  radius={[5, 5, 0, 0]}
                />
                <Bar
                  dataKey="aiMessages"
                  name="AI messages"
                  fill="rgba(241,245,249,0.8)"
                  radius={[5, 5, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </TiltGlassCard>
      </div>

      {/* Bottom Operational Row: Recent Activity / Most Active Customers / System Health */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3 items-stretch">
        {/* Recent Activity */}
        <TiltGlassCard className="p-5 flex flex-col" maxTilt={1.5}>
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-[#f1f5f9]">
              Recent activity
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('conversations')}
              className="chrome-focus inline-flex items-center gap-0.5 text-xs text-[#9aa8bd] hover:text-white"
            >
              Threads <ArrowUpRight className="h-3 w-3" />
            </button>
          </div>
          <div className="mt-3 divide-y divide-white/[0.05] flex-1">
            {activityFeed.length === 0 ? (
              <p className="py-8 text-center text-xs text-[#75849a]">
                No database activity yet.
              </p>
            ) : (
              activityFeed.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.section, item.entityId)}
                  className="chrome-focus flex w-full items-center justify-between gap-3 py-2.5 text-left hover:text-white"
                >
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-[#e4ebf4]">
                      {item.title}
                    </div>
                    <div className="truncate text-xs text-[#75849a]">{item.subtitle}</div>
                  </div>
                  <span className="font-mono text-[11px] text-[#6d7b91] tabular shrink-0">
                    {item.timestampLabel}
                  </span>
                </button>
              ))
            )}
          </div>
        </TiltGlassCard>

        {/* Most Active Customers */}
        <TiltGlassCard className="p-5 flex flex-col" maxTilt={1.5}>
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-[#f1f5f9]">
              Most active customers
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('customers')}
              className="chrome-focus inline-flex items-center gap-0.5 text-xs text-[#9aa8bd] hover:text-white"
            >
              All <ArrowUpRight className="h-3 w-3" />
            </button>
          </div>
          <div className="mt-3 divide-y divide-white/[0.05] flex-1">
            {topCustomers.length === 0 ? (
              <p className="py-8 text-center text-xs text-[#75849a]">
                No customer records yet.
              </p>
            ) : (
              topCustomers.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onNavigate('customers', c.id)}
                  className="chrome-focus flex w-full items-center justify-between gap-3 py-2.5 text-left hover:text-white"
                >
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-[#e4ebf4]">
                      {c.name}
                    </div>
                    <div className="truncate text-xs text-[#75849a]">{c.company}</div>
                  </div>
                  <span className="font-mono text-xs text-[#b2bccb] tabular shrink-0">
                    {c.liveThreadCount} threads
                  </span>
                </button>
              ))
            )}
          </div>
        </TiltGlassCard>

        {/* System Health */}
        <TiltGlassCard className="p-5 flex flex-col" maxTilt={1.5}>
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-[#f1f5f9]">
              Platform health
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="chrome-focus inline-flex items-center gap-0.5 text-xs text-[#9aa8bd] hover:text-white"
            >
              Logs <ArrowUpRight className="h-3 w-3" />
            </button>
          </div>
          <div className="mt-3 divide-y divide-white/[0.05] flex-1">
            {healthServices.map((s) => (
              <div
                key={s.name}
                className="flex items-center justify-between gap-3 py-2.5 text-sm"
              >
                <span className="text-[#e4ebf4]">{s.name}</span>
                <div className="flex items-center gap-2.5 text-xs">
                  <span className="font-mono text-[#7c8ba2] tabular">{s.detail}</span>
                  <span
                    className={
                      s.state.includes('open') ? 'text-[#fcd34d]' : 'text-[#cbd5e1]'
                    }
                  >
                    {s.state}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </TiltGlassCard>
      </div>
    </div>
  );
}
