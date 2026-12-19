import { stripTrailingSlashes } from './securityMiddleware.js';

export interface MemoryRecordInput {
  id: string;
  customerId: string;
  bankId?: string;
  category: 'Preference' | 'Order' | 'Issue' | 'Interaction';
  title: string;
  text: string;
  source: string;
  pinned?: boolean;
  recallCount?: number;
  updatedAt?: string;
}

export interface RecalledMemoryItem {
  memory: MemoryRecordInput;
  score: number;
  passedThreshold: boolean;
  matchedTerms: string[];
  origin: 'hindsight-live' | 'firestore-isolated';
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'when', 'where',
  'your', 'about', 'have', 'does', 'did', 'can', 'our', 'are', 'you', 'will',
  'please', 'any', 'into', 'over', 'also', 'just', 'hello', 'hey', 'thanks',
]);

function isPrivateOrMetadataHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower === '169.254.169.254' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4 = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

export function getValidatedHindsightBaseUrl(): string | null {
  const raw = (process.env.HINDSIGHT_BASE_URL || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    const allowHttp = process.env.NODE_ENV !== 'production';
    if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
      return null;
    }
    if (parsed.username || parsed.password) return null;
    if (isPrivateOrMetadataHost(parsed.hostname)) return null;
    return stripTrailingSlashes(raw, 512);
  } catch {
    return null;
  }
}

export function getHindsightStatus(): {
  configured: boolean;
  hasApiKey: boolean;
  hasBaseUrl: boolean;
} {
  const hasApiKey = Boolean((process.env.HINDSIGHT_API_KEY || '').trim());
  const hasBaseUrl = Boolean(getValidatedHindsightBaseUrl());
  return {
    configured: hasApiKey && hasBaseUrl,
    hasApiKey,
    hasBaseUrl,
  };
}

function extractQueryTerms(query: string): string[] {
  return Array.from(
    new Set(
      query
        .toLowerCase()
        .split(/[^a-z0-9#_-]+/)
        .filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
    )
  );
}

/**
 * Strictly customer-isolated recall over provided Firestore bank records.
 * Guarantees no record belonging to a different customerId is ever considered.
 */
export function recallIsolatedLocal(
  customerId: string,
  bankId: string,
  query: string,
  allMemories: MemoryRecordInput[],
  topK: number,
  threshold: number,
  memoryEnabled: boolean
): {
  matches: RecalledMemoryItem[];
  used: RecalledMemoryItem[];
} {
  const bankMemories = allMemories.filter((m) => m.customerId === customerId);
  const terms = extractQueryTerms(query);

  const scored: RecalledMemoryItem[] = bankMemories
    .map((memory) => {
      const titleHay = memory.title.toLowerCase();
      const bodyHay = `${memory.text} ${memory.category} ${memory.source}`.toLowerCase();
      const matchedTerms: string[] = [];
      let raw = 0;

      for (const term of terms) {
        if (titleHay.includes(term)) {
          raw += 0.34;
          matchedTerms.push(term);
        } else if (bodyHay.includes(term)) {
          raw += 0.22;
          matchedTerms.push(term);
        }
      }

      if (memory.pinned && raw > 0) raw += 0.12;
      if (terms.length === 0 && memory.pinned) raw = 0.55;

      const score = Math.min(0.99, Math.round(raw * 100) / 100);
      return {
        memory: { ...memory, bankId },
        score,
        passedThreshold: memoryEnabled && score >= threshold,
        matchedTerms,
        origin: 'firestore-isolated' as const,
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.memory.pinned ?? false) - Number(a.memory.pinned ?? false) ||
        (b.memory.recallCount ?? 0) - (a.memory.recallCount ?? 0)
    );

  const used = memoryEnabled
    ? scored.filter((item) => item.passedThreshold).slice(0, topK)
    : [];

  return { matches: scored, used };
}

/**
 * Calls the external Hindsight bank recall API when configured on the server.
 * Always scoped strictly to the derived customer-specific bankId.
 */
export async function recallFromHindsight(
  customerId: string,
  bankId: string,
  query: string,
  fallbackMemories: MemoryRecordInput[],
  topK: number,
  threshold: number,
  memoryEnabled: boolean
): Promise<{
  source: 'hindsight-live' | 'firestore-isolated';
  matches: RecalledMemoryItem[];
  used: RecalledMemoryItem[];
  warning?: string;
}> {
  if (!memoryEnabled) {
    return {
      source: 'firestore-isolated',
      matches: [],
      used: [],
    };
  }

  const baseUrl = getValidatedHindsightBaseUrl();
  const apiKey = (process.env.HINDSIGHT_API_KEY || '').trim();

  if (!baseUrl || !apiKey) {
    const local = recallIsolatedLocal(
      customerId,
      bankId,
      query,
      fallbackMemories,
      topK,
      threshold,
      true
    );
    return { source: 'firestore-isolated', ...local };
  }

  try {
    const endpoint = `${baseUrl}/v1/default/banks/${encodeURIComponent(bankId)}/memories/recall`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: query.slice(0, 1200),
        max_tokens: 1500,
        limit: topK,
      }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (!res.ok) {
      throw new Error(`Hindsight recall returned HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      results?: Array<{
        id?: string;
        text?: string;
        content?: string;
        score?: number;
        type?: string;
        metadata?: Record<string, unknown>;
      }>;
    };

    const remoteItems: RecalledMemoryItem[] = (data.results || [])
      .filter((r) => typeof (r.text || r.content) === 'string')
      .filter((r) => {
        const metaCust = r.metadata?.customerId;
        return typeof metaCust !== 'string' || !metaCust || metaCust === customerId;
      })
      .map((r, idx) => {
        const text = String(r.text || r.content || '').slice(0, 2000);
        const rawScore = typeof r.score === 'number' ? r.score : 0.78;
        const score = Math.min(0.99, Math.max(0.01, Math.round(rawScore * 100) / 100));
        const categoryRaw = String(r.metadata?.category || r.type || 'Interaction');
        const category: MemoryRecordInput['category'] =
          categoryRaw === 'Preference' ||
          categoryRaw === 'Order' ||
          categoryRaw === 'Issue' ||
          categoryRaw === 'Interaction'
            ? categoryRaw
            : 'Interaction';
        return {
          memory: {
            id: String(r.id || `hs-${bankId}-${idx}`),
            customerId,
            bankId,
            category,
            title: String(r.metadata?.title || text.slice(0, 48)).slice(0, 120),
            text,
            source: 'Hindsight Bank',
            pinned: false,
            recallCount: 1,
            updatedAt: 'Hindsight live',
          },
          score,
          passedThreshold: score >= threshold,
          matchedTerms: [],
          origin: 'hindsight-live' as const,
        };
      });

    const local = recallIsolatedLocal(
      customerId,
      bankId,
      query,
      fallbackMemories,
      topK,
      threshold,
      true
    );

    // Deduplicate by lowercased text while keeping highest score
    const dedupMap = new Map<string, RecalledMemoryItem>();
    for (const item of [...remoteItems, ...local.matches]) {
      const key = item.memory.text.trim().toLowerCase().slice(0, 100);
      const prev = dedupMap.get(key);
      if (!prev || item.score > prev.score) {
        dedupMap.set(key, item);
      }
    }

    const merged = Array.from(dedupMap.values()).sort((a, b) => b.score - a.score);
    const used = merged.filter((m) => m.passedThreshold).slice(0, topK);

    return {
      source: 'hindsight-live',
      matches: merged,
      used,
    };
  } catch (err) {
    const local = recallIsolatedLocal(
      customerId,
      bankId,
      query,
      fallbackMemories,
      topK,
      threshold,
      true
    );
    return {
      source: 'firestore-isolated',
      ...local,
      warning: 'External memory service unavailable; used isolated Firestore bank fallback.',
    };
  }
}

/**
 * Retains verified long-term facts into the customer's isolated Hindsight bank.
 */
export async function retainToHindsight(
  bankId: string,
  items: Array<{
    category: MemoryRecordInput['category'];
    title: string;
    text: string;
    source: string;
  }>
): Promise<{ retained: boolean; provider: 'hindsight-live' | 'not-configured'; error?: string }> {
  const baseUrl = getValidatedHindsightBaseUrl();
  const apiKey = (process.env.HINDSIGHT_API_KEY || '').trim();
  if (!baseUrl || !apiKey) {
    return { retained: false, provider: 'not-configured' };
  }

  try {
    const endpoint = `${baseUrl}/v1/default/banks/${encodeURIComponent(bankId)}/memories`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        items: items.map((item) => ({
          content: `[${item.category}] ${item.title}: ${item.text}`,
          context: item.source,
          metadata: {
            category: item.category,
            title: item.title,
            source: item.source,
          },
        })),
      }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (!res.ok) {
      return {
        retained: false,
        provider: 'hindsight-live',
        error: `Memory sync returned HTTP ${res.status}.`,
      };
    }
    return { retained: true, provider: 'hindsight-live' };
  } catch {
    return {
      retained: false,
      provider: 'hindsight-live',
      error: 'Unable to reach external memory service.',
    };
  }
}
