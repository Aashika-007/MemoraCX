import type {
  Conversation,
  Customer,
  KnowledgeDoc,
  Memory,
  NavSection,
  SystemEvent,
} from '../types/memoracx';

export interface DerivedBucket {
  label: string;
  customers: number;
  cumulativeCustomers: number;
  conversations: number;
  aiMessages: number;
  memories: number;
  handoffs: number;
  failedEvents: number;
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
  days = 7
): DerivedBucket[] {
  const now = new Date();
  const todayStart = startOfDay(now).getTime();
  const buckets: Array<{ start: number; end: number; label: string }> = [];

  for (let i = days - 1; i >= 0; i--) {
    const start = todayStart - i * DAY_MS;
    const end = start + DAY_MS;
    const d = new Date(start);
    const label = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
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
    const failedEvents = events.filter(
      (e) =>
        e.createdAtMs !== undefined &&
        e.createdAtMs >= b.start &&
        e.createdAtMs < b.end &&
        e.severity === 'error'
    ).length;

    return {
      label: b.label,
      customers: newCustomers,
      cumulativeCustomers: runningCustomers,
      conversations: convsInBucket.length,
      aiMessages,
      memories: memsInBucket,
      handoffs,
      failedEvents,
    };
  });
}

export function buildMonthlySeries(
  customers: Customer[],
  conversations: Conversation[],
  memories: Memory[],
  events: SystemEvent[],
  months = 6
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
    const failedEvents = events.filter(
      (e) =>
        e.createdAtMs !== undefined &&
        e.createdAtMs >= b.start &&
        e.createdAtMs < b.end &&
        e.severity === 'error'
    ).length;

    return {
      label: b.label,
      customers: newCustomers,
      cumulativeCustomers: runningCustomers,
      conversations: convsInBucket.length,
      aiMessages,
      memories: memsInBucket,
      handoffs,
      failedEvents,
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
