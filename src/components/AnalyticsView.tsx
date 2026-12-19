import { useMemo, useState } from 'react';
import { ArrowUpRight, Download, UserCheck } from 'lucide-react';
import { motion } from 'framer-motion';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  buildCsatDistribution,
  buildDailySeries,
  buildMonthlySeries,
  extractRecurringComplaints,
  extractTopFaqTopics,
  getRangeCutoffMs,
  type DateRangeKey,
} from '../lib/analyticsEngine';
import { downloadReportFile } from '../lib/knowledgeEngine';
import type {
  ActivityEventType,
  ActivityLogRecord,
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
  activityLogs?: ActivityLogRecord[];
  onOpenConversation: (conversationId: string) => void;
  onAssignHandoff?: (conversationId: string, agent?: string) => void;
}

const TOOLTIP_STYLE = {
  backgroundColor: 'rgba(10, 13, 20, 0.96)',
  border: '1px solid rgba(255, 255, 255, 0.14)',
  borderRadius: '12px',
  color: '#f1f5f9',
  fontSize: '12px',
};

const ALL_CATEGORIES: Array<'All' | ConversationCategory> = [
  'All',
  'Billing',
  'Technical',
  'Product',
  'Account',
  'Orders',
  'Compliance',
  'General',
];

const EVENT_LABELS: Record<'all' | ActivityEventType, string> = {
  all: 'All events',
  ai_response: 'AI replies',
  kb_upload: 'KB uploads',
  kb_retrieval: 'KB searches',
  memory_op: 'Memory ops',
  handoff: 'Handoffs',
  csat_rating: 'CSAT',
  api_error: 'Errors',
};

export function AnalyticsView({
  customers,
  conversations,
  memories,
  knowledgeDocs,
  events,
  activityLogs = [],
  onOpenConversation,
  onAssignHandoff,
}: AnalyticsViewProps) {
  const [granularity, setGranularity] = useState<'daily' | 'monthly'>('daily');
  const [dateRange, setDateRange] = useState<DateRangeKey>('30D');
  const [categoryFilter, setCategoryFilter] = useState<'All' | ConversationCategory>('All');
  const [tab, setTab] = useState<'trends' | 'usage' | 'categories' | 'traceability'>('trends');
  const [traceFilter, setTraceFilter] = useState<'all' | ActivityEventType>('all');

  const cutoffMs = useMemo(() => getRangeCutoffMs(dateRange), [dateRange]);

  const scopedConversations = useMemo(
    () =>
      conversations.filter((c) => {
        if (cutoffMs > 0 && c.updatedAt < cutoffMs) return false;
        if (categoryFilter !== 'All' && (c.category ?? 'General') !== categoryFilter) {
          return false;
        }
        return true;
      }),
    [conversations, cutoffMs, categoryFilter]
  );

  const scopedCustomers = useMemo(
    () =>
      customers.filter(
        (c) => cutoffMs === 0 || c.createdAtMs === undefined || c.createdAtMs >= cutoffMs
      ),
    [customers, cutoffMs]
  );

  const scopedMemories = useMemo(
    () =>
      memories.filter(
        (m) => cutoffMs === 0 || m.createdAtMs === undefined || m.createdAtMs >= cutoffMs
      ),
    [memories, cutoffMs]
  );

  const scopedEvents = useMemo(
    () =>
      events.filter(
        (e) => cutoffMs === 0 || e.createdAtMs === undefined || e.createdAtMs >= cutoffMs
      ),
    [events, cutoffMs]
  );

  const scopedLogs = useMemo(
    () =>
      activityLogs.filter((l) => {
        if (cutoffMs > 0 && l.createdAtMs !== undefined && l.createdAtMs < cutoffMs) return false;
        if (categoryFilter !== 'All' && l.category && l.category !== categoryFilter) return false;
        return true;
      }),
    [activityLogs, cutoffMs, categoryFilter]
  );

  const series = useMemo(() => {
    const daySpan = dateRange === '7D' ? 7 : dateRange === '30D' ? 14 : 30;
    return granularity === 'daily'
      ? buildDailySeries(
          scopedCustomers,
          scopedConversations,
          scopedMemories,
          scopedEvents,
          daySpan,
          scopedLogs
        )
      : buildMonthlySeries(
          customers,
          scopedConversations,
          memories,
          events,
          6,
          scopedLogs
        );
  }, [
    granularity,
    dateRange,
    scopedCustomers,
    customers,
    scopedConversations,
    scopedMemories,
    memories,
    scopedEvents,
    events,
    scopedLogs,
  ]);

  const totalAiMessages = useMemo(
    () =>
      scopedConversations.reduce(
        (sum, c) =>
          sum +
          (c.aiMessageCount ?? c.messages.filter((m) => m.role === 'assistant').length),
        0
      ),
    [scopedConversations]
  );

  const totalMemoryRecalls = useMemo(
    () => memories.reduce((sum, m) => sum + m.recallCount, 0),
    [memories]
  );

  const totalTokensUsed = useMemo(
    () => scopedLogs.reduce((sum, l) => sum + l.tokensUsed, 0),
    [scopedLogs]
  );

  const avgLatencyMs = useMemo(() => {
    const samples = scopedLogs.filter((l) => l.latencyMs > 0);
    if (samples.length === 0) return 0;
    return Math.round(samples.reduce((s, l) => s + l.latencyMs, 0) / samples.length);
  }, [scopedLogs]);

  const totalApiCalls = useMemo(
    () =>
      scopedLogs.filter(
        (l) => l.eventType === 'ai_response' || l.eventType === 'kb_retrieval'
      ).length,
    [scopedLogs]
  );

  const failedRequestsCount = useMemo(
    () =>
      scopedLogs.filter((l) => l.status === 'error' || l.eventType === 'api_error').length +
      scopedEvents.filter((e) => e.severity === 'error').length,
    [scopedLogs, scopedEvents]
  );

  const ratedConversations = scopedConversations.filter(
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
    () => scopedConversations.filter((c) => c.status !== 'Resolved' || c.handoffRequested),
    [scopedConversations]
  );

  const openErrorCount = scopedEvents.filter(
    (e) => !e.resolved && (e.severity === 'error' || e.severity === 'warning')
  ).length;

  const categoryBreakdown = useMemo(() => {
    const order: ConversationCategory[] = [
      'Billing',
      'Technical',
      'Product',
      'Account',
      'Orders',
      'Compliance',
      'General',
    ];
    return order.map((cat) => ({
      category: cat,
      count: scopedConversations.filter((c) => (c.category ?? 'General') === cat).length,
      handoffs: scopedConversations.filter(
        (c) => (c.category ?? 'General') === cat && c.handoffRequested
      ).length,
    }));
  }, [scopedConversations]);

  const csatDistribution = useMemo(
    () => buildCsatDistribution(scopedConversations),
    [scopedConversations]
  );

  const faqTopics = useMemo(
    () => extractTopFaqTopics(scopedConversations, 6),
    [scopedConversations]
  );

  const recurringComplaints = useMemo(
    () => extractRecurringComplaints(memories, scopedConversations, 5),
    [memories, scopedConversations]
  );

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

  const visibleTraceLogs = useMemo(
    () =>
      traceFilter === 'all'
        ? scopedLogs
        : scopedLogs.filter((l) => l.eventType === traceFilter),
    [scopedLogs, traceFilter]
  );

  const handleExportCsv = () => {
    const header = [
      'Period',
      'New Customers',
      'Cumulative Customers',
      'Conversations',
      'AI Messages',
      'Memories Added',
      'KB Retrievals',
      'API Calls',
      'Tokens Used',
      'Avg Latency (ms)',
      'Handoffs',
      'Failed Requests',
    ].join(',');
    const rows = series.map((p) =>
      [
        `"${p.label}"`,
        p.customers,
        p.cumulativeCustomers,
        p.conversations,
        p.aiMessages,
        p.memories,
        p.kbRetrievals,
        p.apiCalls,
        p.tokensUsed,
        p.avgLatencyMs,
        p.handoffs,
        p.failedEvents,
      ].join(',')
    );
    downloadReportFile(
      `memoracx-analytics-${dateRange.toLowerCase()}-${granularity}.csv`,
      [header, ...rows].join('\n'),
      'text/csv;charset=utf-8'
    );
  };

  const handleExportJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      source: 'Cloud Firestore live records',
      filters: { dateRange, categoryFilter, granularity },
      summary: {
        totalCustomers: customers.length,
        activeCustomers: customers.filter((c) => c.status === 'Active').length,
        totalConversations: scopedConversations.length,
        totalAiMessages,
        totalApiCalls,
        totalTokensUsed,
        avgLatencyMs,
        failedRequests: failedRequestsCount,
        avgCsatStars: avgCsatScore,
        unresolvedThreads: unresolvedThreads.length,
        storedMemories: memories.length,
        totalMemoryRecalls,
        knowledgeDocuments: knowledgeDocs.length,
        openAlerts: openErrorCount,
      },
      series,
      categories: categoryBreakdown,
      csatDistribution,
      topFaqTopics: faqTopics,
      recurringComplaints,
      memoryDistribution: memoryCategoryDist,
      unresolvedQueue: unresolvedThreads.map((c) => ({
        id: c.id,
        title: c.title,
        customer: c.customerName ?? 'Customer',
        category: c.category ?? 'General',
        status: c.status,
        csatRating: c.csatRating ?? null,
        handoffRequested: Boolean(c.handoffRequested),
        handoffAgent: c.handoffAgent ?? null,
      })),
      traceabilityLogs: scopedLogs.slice(0, 60).map((l) => ({
        id: l.id,
        eventType: l.eventType,
        summary: l.summary,
        category: l.category ?? null,
        provider: l.provider,
        latencyMs: l.latencyMs,
        tokensUsed: l.tokensUsed,
        status: l.status,
        timestamp: l.timestamp,
      })),
    };
    downloadReportFile(
      `memoracx-report-${dateRange.toLowerCase()}-${granularity}.json`,
      JSON.stringify(payload, null, 2),
      'application/json'
    );
  };

  const metrics = [
    {
      label: 'Conversations & AI',
      value: scopedConversations.length.toLocaleString(),
      note: `${totalAiMessages} AI msgs · ${customers.length} accounts`,
    },
    {
      label: 'Avg response latency',
      value: avgLatencyMs > 0 ? `${avgLatencyMs}ms` : '—',
      note: `${totalApiCalls} API calls · ${totalTokensUsed.toLocaleString()} tok`,
    },
    {
      label: 'Customer rating',
      value: avgCsatScore === '—' ? '—' : `${avgCsatScore} / 5`,
      note: `${ratedConversations.length} rated threads`,
    },
    {
      label: 'Unresolved & errors',
      value: String(unresolvedThreads.length),
      note: `${failedRequestsCount} failed · ${openErrorCount} alerts`,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header + Filters + Exports */}
      <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight chrome-text sm:text-[28px]">
            Analytics
          </h1>
          <p className="mt-1 text-sm text-[#8d9bb2]">
            Live Firestore &amp; audit telemetry across{' '}
            {dateRange === 'ALL' ? 'all history' : `the last ${dateRange}`}
            {categoryFilter !== 'All' ? ` · ${categoryFilter}` : ''}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Date Range Filter */}
          <div
            className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.07] bg-white/[0.02] p-0.5"
            role="tablist"
            aria-label="Date range"
          >
            {(['7D', '30D', '90D', 'ALL'] as DateRangeKey[]).map((r) => {
              const active = dateRange === r;
              return (
                <button
                  key={r}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setDateRange(r)}
                  className={`chrome-focus rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    active ? 'chrome-surface text-[#07090d]' : 'text-[#8e9cb2] hover:text-white'
                  }`}
                >
                  {r === 'ALL' ? 'All' : r}
                </button>
              );
            })}
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as 'All' | ConversationCategory)}
            aria-label="Filter analytics by category"
            className="chrome-focus rounded-lg border border-white/10 bg-[#0b0e15] px-2.5 py-1.5 text-xs text-white"
          >
            {ALL_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat === 'All' ? 'All topics' : cat}
              </option>
            ))}
          </select>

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
            { id: 'traceability', label: `Traceability (${scopedLogs.length})` },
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

      {/* TAB 1: Customer Growth, Conversation Volume & CSAT Distribution */}
      {tab === 'trends' && (
        <div className="space-y-5">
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

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
            <TiltGlassCard className="lg:col-span-5 p-6" maxTilt={1}>
              <h2 className="font-display text-base font-semibold text-[#f1f5f9]">
                CSAT rating distribution
              </h2>
              <p className="mt-1 text-xs text-[#8493a9]">
                {ratedConversations.length} rated threads · avg {avgCsatScore} / 5
              </p>
              <div className="mt-4 h-[200px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={csatDistribution} margin={{ top: 10, right: 8, left: -20, bottom: 0 }}>
                    <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 6" />
                    <XAxis dataKey="stars" stroke="#75849a" fontSize={11} />
                    <YAxis allowDecimals={false} stroke="#75849a" fontSize={11} />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Bar dataKey="count" name="Threads" fill="rgba(241,245,249,0.78)" radius={[5, 5, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </TiltGlassCard>

            <TiltGlassCard className="lg:col-span-7 p-6" interactive={false}>
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div>
                  <h2 className="font-display text-sm font-semibold text-[#f1f5f9]">
                    Frequently asked topics
                  </h2>
                  <p className="mt-0.5 text-xs text-[#7c8ba2]">
                    Extracted from live conversation text
                  </p>
                  <div className="mt-3 space-y-2">
                    {faqTopics.length === 0 ? (
                      <p className="text-xs text-[#75849a]">Not enough messages yet.</p>
                    ) : (
                      faqTopics.map((topic) => (
                        <div
                          key={topic.label}
                          className="flex items-center justify-between gap-2 border-b border-white/[0.05] pb-2 text-xs"
                        >
                          <span className="text-[#dce3ee] truncate">
                            {topic.label}
                            <span className="ml-2 text-[#6f7f96]">{topic.category}</span>
                          </span>
                          <span className="font-mono text-[#9aa8bd] tabular shrink-0">
                            {topic.count} threads
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div>
                  <h2 className="font-display text-sm font-semibold text-[#f1f5f9]">
                    Recurring complaints &amp; issues
                  </h2>
                  <p className="mt-0.5 text-xs text-[#7c8ba2]">
                    From Hindsight issue memories &amp; open queue
                  </p>
                  <div className="mt-3 space-y-2">
                    {recurringComplaints.length === 0 ? (
                      <p className="text-xs text-[#75849a]">No recurring issues detected.</p>
                    ) : (
                      recurringComplaints.map((item) => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 border-b border-white/[0.05] pb-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-[#dce3ee]">{item.title}</div>
                            <div className="text-[11px] text-[#6f7f96]">{item.source}</div>
                          </div>
                          <span className="font-mono text-[#fcd34d] tabular shrink-0">
                            {item.count}×
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </TiltGlassCard>
          </div>
        </div>
      )}

      {/* TAB 2: AI Latency, Tokens, API Usage & Memory Activity */}
      {tab === 'usage' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-stretch">
          <TiltGlassCard className="lg:col-span-6 p-6" maxTilt={1.2}>
            <h2 className="font-display text-base font-semibold text-[#f1f5f9]">
              Response latency (ms)
            </h2>
            <p className="mt-1 text-xs text-[#8493a9]">
              Average {avgLatencyMs > 0 ? `${avgLatencyMs}ms` : '—'} from live audit logs
            </p>
            <div className="mt-5 h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={series} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 6" />
                  <XAxis dataKey="label" stroke="#75849a" fontSize={11} />
                  <YAxis allowDecimals={false} stroke="#75849a" fontSize={11} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Line
                    type="monotone"
                    dataKey="avgLatencyMs"
                    name="Avg latency (ms)"
                    stroke="#f1f5f9"
                    strokeWidth={2.2}
                    dot={{ r: 3.5, fill: '#f1f5f9' }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </TiltGlassCard>

          <TiltGlassCard className="lg:col-span-6 p-6" maxTilt={1.2}>
            <h2 className="font-display text-base font-semibold text-[#f1f5f9]">
              Tokens, API usage &amp; failed requests
            </h2>
            <p className="mt-1 text-xs text-[#8493a9]">
              {totalTokensUsed.toLocaleString()} tokens · {totalApiCalls} calls · {failedRequestsCount} failed
            </p>
            <div className="mt-5 h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={series} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 6" />
                  <XAxis dataKey="label" stroke="#75849a" fontSize={11} />
                  <YAxis allowDecimals={false} stroke="#75849a" fontSize={11} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar
                    dataKey="tokensUsed"
                    name="Tokens used"
                    fill="rgba(241,245,249,0.68)"
                    radius={[5, 5, 0, 0]}
                  />
                  <Line
                    type="monotone"
                    dataKey="failedEvents"
                    name="Failed requests"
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
              AI-generated messages &amp; KB searches
            </h2>
            <p className="mt-1 text-xs text-[#8493a9]">
              {totalAiMessages} AI messages · {knowledgeDocs.reduce((s, d) => s + d.recallCount, 0)} KB citations
            </p>
            <div className="mt-5 h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={series} margin={{ top: 10, right: 8, left: -14, bottom: 0 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 6" />
                  <XAxis dataKey="label" stroke="#75849a" fontSize={11} />
                  <YAxis allowDecimals={false} stroke="#75849a" fontSize={11} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar
                    dataKey="aiMessages"
                    name="AI messages"
                    fill="rgba(226,232,240,0.72)"
                    radius={[5, 5, 0, 0]}
                  />
                  <Line
                    type="monotone"
                    dataKey="kbRetrievals"
                    name="KB searches"
                    stroke="#93c5fd"
                    strokeWidth={2}
                    dot={{ r: 3, fill: '#93c5fd' }}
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
            <div className="mt-5 h-[250px] w-full">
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
              Live thread distribution across all 7 support topics
            </p>
            <div className="mt-5 h-[260px] w-full">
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
                  <div
                    key={conv.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3.5"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenConversation(conv.id)}
                      className="chrome-focus group min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5 text-sm font-medium text-[#edf2f8] group-hover:text-white">
                        <span className="truncate">{conv.title}</span>
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#6e7e94] group-hover:text-white" />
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
                    </button>

                    {onAssignHandoff && !conv.handoffRequested && (
                      <button
                        type="button"
                        onClick={() => onAssignHandoff(conv.id, 'Tier-2 Specialist')}
                        className="chrome-focus inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-[#cbd5e1] hover:border-white/25 hover:text-white shrink-0"
                      >
                        <UserCheck className="h-3 w-3" />
                        Assign human
                      </button>
                    )}
                  </div>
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
                  {knowledgeDocs.slice(0, 5).map((d) => (
                    <div
                      key={d.id}
                      className="flex items-center justify-between gap-3 text-xs"
                    >
                      <span className="truncate text-[#9aa8bd]">
                        {d.title}
                        <span className="ml-2 text-[#64748b]">{d.chunkCount} chunks</span>
                      </span>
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

      {/* TAB 4: Traceable Audit Log */}
      {tab === 'traceability' && (
        <TiltGlassCard className="p-6" interactive={false}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-4">
            <div>
              <h2 className="font-display text-base font-semibold text-[#f1f5f9]">
                Traceable activity &amp; telemetry log
              </h2>
              <p className="mt-0.5 text-xs text-[#7c8ba2]">
                Persisted in Firestore <span className="font-mono">activityLogs</span> · admin-only immutable audit trail
              </p>
            </div>
            <div className="flex flex-wrap gap-1">
              {(['all', 'ai_response', 'kb_upload', 'kb_retrieval', 'memory_op', 'handoff', 'csat_rating', 'api_error'] as const).map(
                (key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTraceFilter(key)}
                    className={`chrome-focus rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      traceFilter === key
                        ? 'chrome-surface text-[#07090d]'
                        : 'text-[#8e9cb2] hover:bg-white/[0.05] hover:text-white'
                    }`}
                  >
                    {EVENT_LABELS[key]}
                  </button>
                )
              )}
            </div>
          </div>

          {visibleTraceLogs.length === 0 ? (
            <p className="py-10 text-center text-sm text-[#7c8ba2]">
              No matching audit records yet. Interactions, uploads, searches, and handoffs will appear here automatically.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/[0.06] text-[11px] text-[#7c8ba2]">
                  <tr>
                    <th className="py-2.5 pr-4 font-medium">Event</th>
                    <th className="py-2.5 pr-4 font-medium">Summary</th>
                    <th className="py-2.5 pr-4 font-medium">Provider</th>
                    <th className="py-2.5 pr-4 font-medium text-right">Latency</th>
                    <th className="py-2.5 pr-4 font-medium text-right">Tokens</th>
                    <th className="py-2.5 font-medium text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.04]">
                  {visibleTraceLogs.map((entry) => (
                    <tr key={entry.id} className="hover:bg-white/[0.02]">
                      <td className="py-3 pr-4 font-mono text-[11px] text-[#cbd5e1] whitespace-nowrap">
                        <span
                          className={
                            entry.status === 'error'
                              ? 'text-[#fca5a5]'
                              : entry.status === 'warning'
                                ? 'text-[#fcd34d]'
                                : 'text-[#dce3ee]'
                          }
                        >
                          {EVENT_LABELS[entry.eventType]}
                        </span>
                      </td>
                      <td className="py-3 pr-4 text-[#e2e8f0] max-w-[340px] truncate">
                        {entry.summary}
                        {entry.category ? (
                          <span className="ml-2 text-[#6f7f96]">{entry.category}</span>
                        ) : null}
                      </td>
                      <td className="py-3 pr-4 font-mono text-[11px] text-[#8d9bb2] whitespace-nowrap">
                        {entry.provider}
                      </td>
                      <td className="py-3 pr-4 text-right font-mono text-[#9aa8bd] tabular whitespace-nowrap">
                        {entry.latencyMs > 0 ? `${entry.latencyMs}ms` : '—'}
                      </td>
                      <td className="py-3 pr-4 text-right font-mono text-[#9aa8bd] tabular whitespace-nowrap">
                        {entry.tokensUsed > 0 ? entry.tokensUsed.toLocaleString() : '—'}
                      </td>
                      <td className="py-3 text-right font-mono text-[#75849a] tabular whitespace-nowrap">
                        {entry.timestamp}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </TiltGlassCard>
      )}
    </div>
  );
}
