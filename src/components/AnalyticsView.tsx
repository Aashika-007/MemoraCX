import { useMemo, useState } from 'react';
import { ArrowUpRight, Download } from 'lucide-react';
import { motion } from 'framer-motion';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { buildDailySeries, buildMonthlySeries } from '../lib/analyticsEngine';
import { downloadReportFile } from '../lib/knowledgeEngine';
import type {
  Conversation,
  ConversationCategory,
  Customer,
  KnowledgeDoc,
  Memory,
  MemoryCategory,
  SystemEvent,
} from '../types/memoracx';
import { DepthLayer, TiltGlassCard } from './MotionPrimitives';

interface AnalyticsViewProps {
  customers: Customer[];
  conversations: Conversation[];
  memories: Memory[];
  knowledgeDocs: KnowledgeDoc[];
  events: SystemEvent[];
  onOpenConversation: (conversationId: string) => void;
}

const TOOLTIP_STYLE = {
  backgroundColor: 'rgba(10, 13, 20, 0.96)',
  border: '1px solid rgba(255, 255, 255, 0.14)',
  borderRadius: '12px',
  color: '#f1f5f9',
  fontSize: '12px',
};

export function AnalyticsView({
  customers,
  conversations,
  memories,
  knowledgeDocs,
  events,
  onOpenConversation,
}: AnalyticsViewProps) {
  const [granularity, setGranularity] = useState<'daily' | 'monthly'>('daily');
  const [tab, setTab] = useState<'trends' | 'usage' | 'categories'>('trends');

  const series = useMemo(
    () =>
      granularity === 'daily'
        ? buildDailySeries(customers, conversations, memories, events, 7)
        : buildMonthlySeries(customers, conversations, memories, events, 6),
    [granularity, customers, conversations, memories, events]
  );

  const totalAiMessages = useMemo(
    () =>
      conversations.reduce(
        (sum, c) =>
          sum +
          (c.aiMessageCount ?? c.messages.filter((m) => m.role === 'assistant').length),
        0
      ),
    [conversations]
  );

  const totalMemoryRecalls = useMemo(
    () => memories.reduce((sum, m) => sum + m.recallCount, 0),
    [memories]
  );

  const ratedConversations = conversations.filter(
    (c) => typeof c.csatRating === 'number'
  );
  const avgCsatScore =
    ratedConversations.length > 0
      ? (
          ratedConversations.reduce((s, c) => s + (c.csatRating ?? 0), 0) /
          ratedConversations.length
        ).toFixed(1)
      : '—';

  const unresolvedThreads = useMemo(
    () => conversations.filter((c) => c.status !== 'Resolved' || c.handoffRequested),
    [conversations]
  );

  const openErrorCount = events.filter(
    (e) => !e.resolved && (e.severity === 'error' || e.severity === 'warning')
  ).length;

  const categoryBreakdown = useMemo(() => {
    const order: ConversationCategory[] = [
      'Billing',
      'Technical',
      'Orders',
      'Compliance',
      'General',
    ];
    return order.map((cat) => ({
      category: cat,
      count: conversations.filter((c) => (c.category ?? 'General') === cat).length,
      handoffs: conversations.filter(
        (c) => (c.category ?? 'General') === cat && c.handoffRequested
      ).length,
    }));
  }, [conversations]);

  const memoryCategoryDist = useMemo(() => {
    const order: MemoryCategory[] = ['Preference', 'Order', 'Issue', 'Interaction'];
    const total = Math.max(1, memories.length);
    return order.map((cat) => {
      const count = memories.filter((m) => m.category === cat).length;
      return {
        category: cat,
        count,
        share: memories.length > 0 ? Math.round((count / total) * 100) : 0,
      };
    });
  }, [memories]);

  const handleExportCsv = () => {
    const header = [
      'Period',
      'New Customers',
      'Cumulative Customers',
      'Conversations',
      'AI Messages',
      'Memories Added',
      'Handoffs',
      'Error Events',
    ].join(',');
    const rows = series.map((p) =>
      [
        p.label,
        p.customers,
        p.cumulativeCustomers,
        p.conversations,
        p.aiMessages,
        p.memories,
        p.handoffs,
        p.failedEvents,
      ].join(',')
    );
    downloadReportFile(
      `memoracx-live-analytics-${granularity}.csv`,
      [header, ...rows].join('\n'),
      'text/csv;charset=utf-8'
    );
  };

  const handleExportJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      source: 'Cloud Firestore live records',
      granularity,
      summary: {
        totalCustomers: customers.length,
        activeCustomers: customers.filter((c) => c.status === 'Active').length,
        totalConversations: conversations.length,
        totalAiMessages,
        avgCsatStars: avgCsatScore,
        unresolvedThreads: unresolvedThreads.length,
        storedMemories: memories.length,
        totalMemoryRecalls,
        knowledgeDocuments: knowledgeDocs.length,
        openAlerts: openErrorCount,
      },
      series,
      categories: categoryBreakdown,
      memoryDistribution: memoryCategoryDist,
      unresolvedQueue: unresolvedThreads.map((c) => ({
        id: c.id,
        title: c.title,
        customer: c.customerName ?? 'Customer',
        category: c.category ?? 'General',
        status: c.status,
        csatRating: c.csatRating ?? null,
        handoffRequested: Boolean(c.handoffRequested),
      })),
    };
    downloadReportFile(
      `memoracx-live-report-${granularity}.json`,
      JSON.stringify(payload, null, 2),
      'application/json'
    );
  };

  const metrics = [
    {
      label: 'Registered customers',
      value: customers.length.toLocaleString(),
      note: `${customers.filter((c) => c.status === 'Active').length} active`,
    },
    {
      label: 'AI-generated messages',
      value: totalAiMessages.toLocaleString(),
      note: `${conversations.length} conversations`,
    },
    {
      label: 'Customer rating',
      value: avgCsatScore === '—' ? '—' : `${avgCsatScore} / 5`,
      note: `${ratedConversations.length} rated threads`,
    },
    {
      label: 'Unresolved & alerts',
      value: String(unresolvedThreads.length),
      note: `${openErrorCount} open system alerts`,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header + Granularity + Exports */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight chrome-text sm:text-[28px]">
            Analytics
          </h1>
          <p className="mt-1 text-sm text-[#8d9bb2]">
            Live database aggregations across {granularity === 'daily' ? 'the last 7 days' : 'the last 6 months'}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.07] bg-white/[0.02] p-0.5"
            role="tablist"
            aria-label="Analytics granularity"
          >
            {(['daily', 'monthly'] as const).map((g) => {
              const active = granularity === g;
              return (
                <button
                  key={g}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setGranularity(g)}
                  className={`chrome-focus relative rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors whitespace-nowrap shrink-0 ${
                    active ? 'text-[#07090d]' : 'text-[#8e9cb2] hover:text-white'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="analyticsGranularityActive"
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                      className="absolute inset-0 rounded-md chrome-surface"
                      aria-hidden="true"
                    />
                  )}
                  <span className="relative z-10">{g}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            className="chrome-focus inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-[#dce3ee] hover:border-white/20 hover:bg-white/[0.06]"
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="chrome-focus inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-[#dce3ee] hover:border-white/20 hover:bg-white/[0.06]"
          >
            <Download className="h-3.5 w-3.5" />
            JSON
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map((m) => (
          <TiltGlassCard key={m.label} className="p-5" maxTilt={3}>
            <DepthLayer depth={0.6}>
              <div className="text-[13px] font-medium text-[#9aa8bd]">{m.label}</div>
            </DepthLayer>
            <DepthLayer depth={1.1}>
              <div className="mt-3 font-display text-3xl font-semibold chrome-text tabular">
                {m.value}
              </div>
              <div className="mt-1 text-xs text-[#79889e]">{m.note}</div>
            </DepthLayer>
          </TiltGlassCard>
        ))}
      </div>

      {/* Segmented Tabs */}
      <div
        className="inline-flex items-center gap-0.5 overflow-x-auto rounded-lg border border-white/[0.07] bg-white/[0.02] p-0.5"
        role="tablist"
        aria-label="Analytics sections"
      >
        {(
          [
            { id: 'trends', label: 'Growth & volume' },
            { id: 'usage', label: 'AI & memory usage' },
            { id: 'categories', label: 'Categories & handoff' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={`chrome-focus relative rounded-md px-3.5 py-1.5 text-xs font-medium whitespace-nowrap ${
              tab === item.id ? 'text-[#07090d]' : 'text-[#8e9cb2] hover:text-white'
            }`}
          >
            {tab === item.id && (
              <motion.span
                layoutId="analyticsSectionTab"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                className="absolute inset-0 rounded-md chrome-surface"
                aria-hidden="true"
              />
            )}
            <span className="relative z-10">{item.label}</span>
          </button>
        ))}
      </div>

      {/* TAB 1: Customer Growth & Conversation Volume */}
      {tab === 'trends' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-stretch">
          <TiltGlassCard className="lg:col-span-6 p-6" maxTilt={1.2}>
            <h2 className="font-display text-base font-semibold text-[#f1f5f9]">
              Customer growth
            </h2>
            <p className="mt-1 text-xs text-[#8493a9]">
              Cumulative registered customers and new sign-ups ({granularity})
            </p>
            <div className="mt-5 h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={series} margin={{ top: 10, right: 8, left: -14, bottom: 0 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 6" />
                  <XAxis dataKey="label" stroke="#75849a" fontSize={11} />
                  <YAxis allowDecimals={false} stroke="#75849a" fontSize={11} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar
                    dataKey="customers"
                    name="New sign-ups"
                    fill="rgba(148,163,184,0.45)"
                    radius={[5, 5, 0, 0]}
                  />
                  <Line
                    type="monotone"
                    dataKey="cumulativeCustomers"
                    name="Total customers"
                    stroke="#f1f5f9"
                    strokeWidth={2.2}
                    dot={{ r: 3.5, fill: '#f1f5f9' }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </TiltGlassCard>

          <TiltGlassCard className="lg:col-span-6 p-6" maxTilt={1.2}>
            <h2 className="font-display text-base font-semibold text-[#f1f5f9]">
              Conversation volume
            </h2>
            <p className="mt-1 text-xs text-[#8493a9]">
              Threads updated and handoffs triggered ({granularity})
            </p>
            <div className="mt-5 h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={series} margin={{ top: 10, right: 10, left: -14, bottom: 0 }}>
                  <defs>
                    <linearGradient id="convTrendFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#e2e8f0" stopOpacity={0.34} />
                      <stop offset="95%" stopColor="#e2e8f0" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 6" />
                  <XAxis dataKey="label" stroke="#75849a" fontSize={11} />
                  <YAxis allowDecimals={false} stroke="#75849a" fontSize={11} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Area
                    type="monotone"
                    dataKey="conversations"
                    name="Conversations"
                    stroke="#f1f5f9"
                    strokeWidth={2}
                    fill="url(#convTrendFill)"
                  />
                  <Area
                    type="monotone"
                    dataKey="handoffs"
                    name="Human handoffs"
                    stroke="#fcd34d"
                    strokeWidth={1.6}
                    fill="rgba(252,211,77,0.12)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </TiltGlassCard>
        </div>
      )}

      {/* TAB 2: AI Usage & Memory Activity */}
      {tab === 'usage' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-stretch">
          <TiltGlassCard className="lg:col-span-6 p-6" maxTilt={1.2}>
            <h2 className="font-display text-base font-semibold text-[#f1f5f9]">
              AI-generated messages &amp; errors
            </h2>
            <p className="mt-1 text-xs text-[#8493a9]">
              {totalAiMessages} AI messages · {openErrorCount} open system alerts
            </p>
            <div className="mt-5 h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={series} margin={{ top: 10, right: 8, left: -14, bottom: 0 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 6" />
                  <XAxis dataKey="label" stroke="#75849a" fontSize={11} />
                  <YAxis allowDecimals={false} stroke="#75849a" fontSize={11} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar
                    dataKey="aiMessages"
                    name="AI messages"
                    fill="rgba(241,245,249,0.72)"
                    radius={[5, 5, 0, 0]}
                  />
                  <Line
                    type="monotone"
                    dataKey="failedEvents"
                    name="System error events"
                    stroke="#fcd34d"
                    strokeWidth={2}
                    dot={{ r: 3.5, fill: '#fcd34d' }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </TiltGlassCard>

          <TiltGlassCard className="lg:col-span-6 p-6" maxTilt={1.2}>
            <h2 className="font-display text-base font-semibold text-[#f1f5f9]">
              Hindsight memories stored
            </h2>
            <p className="mt-1 text-xs text-[#8493a9]">
              {memories.length} memories · {totalMemoryRecalls} total retrievals
            </p>
            <div className="mt-5 h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={series} margin={{ top: 10, right: 8, left: -14, bottom: 0 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 6" />
                  <XAxis dataKey="label" stroke="#75849a" fontSize={11} />
                  <YAxis allowDecimals={false} stroke="#75849a" fontSize={11} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar
                    dataKey="memories"
                    name="Memories added"
                    fill="rgba(226,232,240,0.68)"
                    radius={[5, 5, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </TiltGlassCard>
        </div>
      )}

      {/* TAB 3: Categories & Unresolved Queue */}
      {tab === 'categories' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
          <TiltGlassCard className="lg:col-span-6 p-6" maxTilt={1.2}>
            <h2 className="font-display text-base font-semibold text-[#f1f5f9]">
              Conversation categorization
            </h2>
            <p className="mt-1 text-xs text-[#8493a9]">
              Live thread distribution from Firestore
            </p>
            <div className="mt-5 h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={categoryBreakdown} margin={{ top: 10, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 6" />
                  <XAxis dataKey="category" stroke="#75849a" fontSize={11} />
                  <YAxis allowDecimals={false} stroke="#75849a" fontSize={11} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar dataKey="count" name="Threads" fill="rgba(241,245,249,0.75)" radius={[6, 6, 0, 0]} />
                  <Bar dataKey="handoffs" name="Handoffs" fill="rgba(252,211,77,0.7)" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="mt-6 border-t border-white/[0.06] pt-4 space-y-3">
              <div className="text-xs font-medium text-[#cbd5e1]">
                Memory distribution ({memories.length} records)
              </div>
              {memoryCategoryDist.map((row) => (
                <div key={row.category} className="space-y-1.5">
                  <div className="flex justify-between text-xs">
                    <span className="text-[#b8c4d6]">{row.category}</span>
                    <span className="font-mono text-[#7c8ba2] tabular">
                      {row.count} · {row.share}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-slate-400/60 to-slate-100/90"
                      style={{ width: `${row.share}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </TiltGlassCard>

          <TiltGlassCard className="lg:col-span-6 p-6" interactive={false}>
            <div className="border-b border-white/[0.06] pb-3">
              <h2 className="font-display text-base font-semibold text-[#f1f5f9]">
                Unresolved &amp; human handoff queue
              </h2>
              <p className="mt-0.5 text-xs text-[#7c8ba2]">
                {unresolvedThreads.length} threads requiring follow-up or agent review
              </p>
            </div>

            <div className="mt-2 divide-y divide-white/[0.05]">
              {unresolvedThreads.length === 0 ? (
                <p className="py-10 text-center text-sm text-[#7c8ba2]">
                  No unresolved conversations in Firestore.
                </p>
              ) : (
                unresolvedThreads.map((conv) => (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => onOpenConversation(conv.id)}
                    className="chrome-focus group flex w-full items-center justify-between gap-3 py-3.5 text-left transition-colors hover:bg-white/[0.02]"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[#edf2f8] truncate group-hover:text-white">
                        {conv.title}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#7c8ba2]">
                        <span>{conv.customerName ?? 'Customer'}</span>
                        <span aria-hidden="true">·</span>
                        <span>{conv.category ?? 'General'}</span>
                        <span aria-hidden="true">·</span>
                        <span className={conv.handoffRequested ? 'text-[#fcd34d]' : ''}>
                          {conv.handoffRequested
                            ? `Handoff: ${conv.handoffAgent || 'Tier-2'}`
                            : conv.status}
                        </span>
                      </div>
                    </div>
                    <ArrowUpRight className="h-4 w-4 shrink-0 text-[#6e7e94] group-hover:text-white" />
                  </button>
                ))
              )}
            </div>

            <div className="mt-5 border-t border-white/[0.06] pt-4">
              <div className="text-xs font-medium text-[#cbd5e1]">
                Knowledge base coverage ({knowledgeDocs.length} docs)
              </div>
              {knowledgeDocs.length === 0 ? (
                <p className="mt-2 text-xs text-[#75849a]">
                  No documents uploaded yet.
                </p>
              ) : (
                <div className="mt-2.5 space-y-2">
                  {knowledgeDocs.slice(0, 4).map((d) => (
                    <div
                      key={d.id}
                      className="flex items-center justify-between gap-3 text-xs"
                    >
                      <span className="truncate text-[#9aa8bd]">{d.title}</span>
                      <span className="font-mono text-[#dce3ee] tabular shrink-0">
                        {d.recallCount} recalls
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </TiltGlassCard>
        </div>
      )}
    </div>
  );
}
