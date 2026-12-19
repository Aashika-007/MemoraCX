import type {
  ActivityLogRecord,
  Conversation,
  Customer,
  KnowledgeDoc,
  Memory,
  NavSection,
  SystemEvent,
} from '../types/memoracx';

export type DateRangeKey = '7D' | '30D' | '90D' | 'ALL';

export interface DerivedBucket {
  label: string;
  customers: number;
  cumulativeCustomers: number;
  conversations: number;
  aiMessages: number;
  memories: number;
  handoffs: number;
  failedEvents: number;
  avgLatencyMs: number;
  tokensUsed: number;
  apiCalls: number;
  kbRetrievals: number;
}

export interface ActivityFeedItem {
  id: string;
  title: string;
  subtitle: string;
  timestampLabel: string;
  sortMs: number;
  section: NavSection;
  entityId?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function buildDailySeries(
  customers: Customer[],
  conversations: Conversation[],
  memories: Memory[],
  events: SystemEvent[],
  days = 7,
  activityLogs: ActivityLogRecord[] = []
): DerivedBucket[] {
  const now = new Date();
  const todayStart = startOfDay(now).getTime();
  const buckets: Array<{ start: number; end: number; label: string }> = [];

  for (let i = days - 1; i >= 0; i--) {
    const start = todayStart - i * DAY_MS;
    const end = start + DAY_MS;
    const d = new Date(start);
    const label = days > 14
      ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
    buckets.push({ start, end, label });
  }

  let runningCustomers = customers.filter(
    (c) => (c.createdAtMs ?? 0) < buckets[0].start && c.createdAtMs !== undefined
  ).length;

  return buckets.map((b) => {
    const newCustomers = customers.filter(
      (c) => c.createdAtMs !== undefined && c.createdAtMs >= b.start && c.createdAtMs < b.end
    ).length;
    runningCustomers += newCustomers;

    const convsInBucket = conversations.filter(
      (c) => c.updatedAt >= b.start && c.updatedAt < b.end
    );
    const aiMessages = convsInBucket.reduce(
      (sum, c) =>
        sum +
        (c.aiMessageCount ?? c.messages.filter((m) => m.role === 'assistant').length),
      0
    );
    const memsInBucket = memories.filter(
      (m) => m.createdAtMs !== undefined && m.createdAtMs >= b.start && m.createdAtMs < b.end
    ).length;
    const handoffs = convsInBucket.filter((c) => c.handoffRequested).length;

    const logsInBucket = activityLogs.filter(
      (l) => l.createdAtMs !== undefined && l.createdAtMs >= b.start && l.createdAtMs < b.end
    );
    const latencyLogs = logsInBucket.filter((l) => l.latencyMs > 0);
    const avgLatencyMs =
      latencyLogs.length > 0
        ? Math.round(latencyLogs.reduce((s, l) => s + l.latencyMs, 0) / latencyLogs.length)
        : 0;
    const tokensUsed = logsInBucket.reduce((s, l) => s + l.tokensUsed, 0);
    const apiCalls = logsInBucket.filter(
      (l) => l.eventType === 'ai_response' || l.eventType === 'kb_retrieval'
    ).length;
    const kbRetrievals = logsInBucket.filter((l) => l.eventType === 'kb_retrieval').length;
    const logErrors = logsInBucket.filter((l) => l.status === 'error' || l.eventType === 'api_error').length;

    const failedEvents =
      events.filter(
        (e) =>
          e.createdAtMs !== undefined &&
          e.createdAtMs >= b.start &&
          e.createdAtMs < b.end &&
          e.severity === 'error'
      ).length + logErrors;

    return {
      label: b.label,
      customers: newCustomers,
      cumulativeCustomers: runningCustomers,
      conversations: convsInBucket.length,
      aiMessages,
      memories: memsInBucket,
      handoffs,
      failedEvents,
      avgLatencyMs,
      tokensUsed,
      apiCalls,
      kbRetrievals,
    };
  });
}

export function buildMonthlySeries(
  customers: Customer[],
  conversations: Conversation[],
  memories: Memory[],
  events: SystemEvent[],
  months = 6,
  activityLogs: ActivityLogRecord[] = []
): DerivedBucket[] {
  const now = new Date();
  const buckets: Array<{ start: number; end: number; label: string }> = [];

  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const next = new Date(now.getFullYear(), now.getMonth() - i + 1, 1);
    buckets.push({
      start: startOfMonth(d).getTime(),
      end: startOfMonth(next).getTime(),
      label: d.toLocaleDateString(undefined, { month: 'short' }),
    });
  }

  let runningCustomers = customers.filter(
    (c) => (c.createdAtMs ?? 0) < buckets[0].start && c.createdAtMs !== undefined
  ).length;

  return buckets.map((b) => {
    const newCustomers = customers.filter(
      (c) => c.createdAtMs !== undefined && c.createdAtMs >= b.start && c.createdAtMs < b.end
    ).length;
    runningCustomers += newCustomers;

    const convsInBucket = conversations.filter(
      (c) => c.updatedAt >= b.start && c.updatedAt < b.end
    );
    const aiMessages = convsInBucket.reduce(
      (sum, c) =>
        sum +
        (c.aiMessageCount ?? c.messages.filter((m) => m.role === 'assistant').length),
      0
    );
    const memsInBucket = memories.filter(
      (m) => m.createdAtMs !== undefined && m.createdAtMs >= b.start && m.createdAtMs < b.end
    ).length;
    const handoffs = convsInBucket.filter((c) => c.handoffRequested).length;

    const logsInBucket = activityLogs.filter(
      (l) => l.createdAtMs !== undefined && l.createdAtMs >= b.start && l.createdAtMs < b.end
    );
    const latencyLogs = logsInBucket.filter((l) => l.latencyMs > 0);
    const avgLatencyMs =
      latencyLogs.length > 0
        ? Math.round(latencyLogs.reduce((s, l) => s + l.latencyMs, 0) / latencyLogs.length)
        : 0;
    const tokensUsed = logsInBucket.reduce((s, l) => s + l.tokensUsed, 0);
    const apiCalls = logsInBucket.filter(
      (l) => l.eventType === 'ai_response' || l.eventType === 'kb_retrieval'
    ).length;
    const kbRetrievals = logsInBucket.filter((l) => l.eventType === 'kb_retrieval').length;
    const logErrors = logsInBucket.filter((l) => l.status === 'error' || l.eventType === 'api_error').length;

    const failedEvents =
      events.filter(
        (e) =>
          e.createdAtMs !== undefined &&
          e.createdAtMs >= b.start &&
          e.createdAtMs < b.end &&
          e.severity === 'error'
      ).length + logErrors;

    return {
      label: b.label,
      customers: newCustomers,
      cumulativeCustomers: runningCustomers,
      conversations: convsInBucket.length,
      aiMessages,
      memories: memsInBucket,
      handoffs,
      failedEvents,
      avgLatencyMs,
      tokensUsed,
      apiCalls,
      kbRetrievals,
    };
  });
}

export function buildRecentActivityFeed(
  customers: Customer[],
  conversations: Conversation[],
  memories: Memory[],
  knowledgeDocs: KnowledgeDoc[],
  events: SystemEvent[],
  limitCount = 6
): ActivityFeedItem[] {
  const items: ActivityFeedItem[] = [];

  for (const c of conversations) {
    items.push({
      id: `conv-${c.id}`,
      title: c.title,
      subtitle: `${c.customerName ?? 'Customer'} · ${c.status}${c.handoffRequested ? ' · Handoff' : ''}`,
      timestampLabel: c.updatedLabel,
      sortMs: c.updatedAt,
      section: 'conversations',
      entityId: c.id,
    });
  }

  for (const cust of customers) {
    if (cust.createdAtMs) {
      items.push({
        id: `cust-${cust.id}`,
        title: `Account registered: ${cust.name}`,
        subtitle: `${cust.company} · ${cust.plan}`,
        timestampLabel: cust.joinedAt,
        sortMs: cust.createdAtMs,
        section: 'customers',
        entityId: cust.id,
      });
    }
  }

  for (const m of memories) {
    items.push({
      id: `mem-${m.id}`,
      title: `Memory: ${m.title}`,
      subtitle: `${m.category} · ${m.recallCount} recalls`,
      timestampLabel: m.updatedAt,
      sortMs: m.createdAtMs ?? 0,
      section: 'memory',
      entityId: m.id,
    });
  }

  for (const d of knowledgeDocs.slice(0, 3)) {
    items.push({
      id: `kb-${d.id}`,
      title: `KB doc: ${d.title}`,
      subtitle: `${d.fileType} · ${d.chunkCount} chunks`,
      timestampLabel: d.updatedAt,
      sortMs: 0,
      section: 'knowledge',
    });
  }

  for (const e of events) {
    items.push({
      id: `evt-${e.id}`,
      title: `${e.serviceName}: ${e.code}`,
      subtitle: e.resolved ? 'Resolved' : e.severity,
      timestampLabel: e.timestamp,
      sortMs: e.createdAtMs ?? 0,
      section: 'settings',
    });
  }

  return items.sort((a, b) => b.sortMs - a.sortMs).slice(0, limitCount);
}

export interface TopicInsightItem {
  label: string;
  count: number;
  category: string;
}

const INSIGHT_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'when', 'where',
  'your', 'about', 'have', 'does', 'did', 'can', 'our', 'are', 'you', 'will',
  'please', 'any', 'into', 'over', 'also', 'just', 'how', 'who', 'was', 'were',
  'thread', 'support', 'new', 'help', 'question', 'issue', 'need', 'want',
]);

export function extractTopFaqTopics(
  conversations: Conversation[],
  limitCount = 6
): TopicInsightItem[] {
  const counts = new Map<string, { count: number; category: string }>();
  for (const c of conversations) {
    const sample = [
      c.title,
      ...c.messages.filter((m) => m.role === 'user').map((m) => m.content),
    ].join(' ');
    const terms = Array.from(
      new Set(
        sample
          .toLowerCase()
          .split(/[^a-z0-9#_-]+/)
          .filter((w) => w.length >= 4 && !INSIGHT_STOP_WORDS.has(w))
      )
    );
    for (const term of terms) {
      const prev = counts.get(term);
      counts.set(term, {
        count: (prev?.count ?? 0) + 1,
        category: prev?.category || c.category || 'General',
      });
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, limitCount)
    .map(([label, meta]) => ({ label, count: meta.count, category: meta.category }));
}

export function extractRecurringComplaints(
  memories: Memory[],
  conversations: Conversation[],
  limitCount = 5
): Array<{ id: string; title: string; source: string; count: number }> {
  const issueMap = new Map<string, { id: string; title: string; source: string; count: number }>();

  for (const m of memories.filter((item) => item.category === 'Issue')) {
    const key = m.title.toLowerCase().trim();
    const prev = issueMap.get(key);
    issueMap.set(key, {
      id: m.id,
      title: m.title,
      source: 'Hindsight issue memory',
      count: (prev?.count ?? 0) + Math.max(1, m.recallCount),
    });
  }

  for (const c of conversations.filter((item) => item.status !== 'Resolved' || item.handoffRequested)) {
    const key = c.title.toLowerCase().trim();
    if (!issueMap.has(key)) {
      issueMap.set(key, {
        id: c.id,
        title: c.title,
        source: c.handoffRequested ? 'Escalated thread' : 'Unresolved thread',
        count: 1,
      });
    }
  }

  return Array.from(issueMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, limitCount);
}

export function buildCsatDistribution(
  conversations: Conversation[]
): Array<{ stars: string; count: number }> {
  return [1, 2, 3, 4, 5].map((n) => ({
    stars: `${n}★`,
    count: conversations.filter((c) => c.csatRating === n).length,
  }));
}

export function getRangeCutoffMs(range: DateRangeKey): number {
  const now = Date.now();
  if (range === '7D') return now - 7 * DAY_MS;
  if (range === '30D') return now - 30 * DAY_MS;
  if (range === '90D') return now - 90 * DAY_MS;
  return 0;
}
