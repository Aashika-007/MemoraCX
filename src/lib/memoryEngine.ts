import type { Memory, SystemConfig } from '../types/memoracx';

export interface RetrievalMatch {
  memory: Memory;
  score: number;
  passedThreshold: boolean;
  matchedTerms: string[];
}

export interface MemoryActivityEntry {
  id: string;
  type: 'created' | 'retrieved' | 'updated' | 'deleted' | 'pinned';
  customerId: string;
  customerName: string;
  bankId: string;
  memoryTitle: string;
  detail: string;
  score?: number;
  timestamp: string;
}

export interface PromptTemplate {
  id: string;
  name: string;
  description: string;
  prompt: string;
  temperature: number;
  topK: number;
  threshold: number;
}

export const PROMPT_TEMPLATES: PromptTemplate[] = [
  {
    id: 'grounded-support',
    name: 'Grounded Support',
    description: 'Balanced default citing verified invoice, order, and preference memories.',
    temperature: 0.35,
    topK: 5,
    threshold: 0.45,
    prompt:
      'You are MemoraCX, an accurate customer support assistant. Always ground answers in recalled Hindsight customer memories when available, cite invoice or order numbers clearly, and maintain a concise, helpful tone.',
  },
  {
    id: 'billing-concise',
    name: 'Billing & Renewals',
    description: 'Direct, tabular answers prioritizing PO numbers, terms, and contacts.',
    temperature: 0.15,
    topK: 6,
    threshold: 0.5,
    prompt:
      'You are MemoraCX Billing Desk. Answer with exact PO numbers, seat counts, renewal dates, and approved finance recipients from the customer memory bank. Avoid speculation and state clearly if a billing record is missing.',
  },
  {
    id: 'technical-ops',
    name: 'Technical Operations',
    description: 'Prioritizes prior incident fixes, SSO/SAML history, and webhook policies.',
    temperature: 0.25,
    topK: 7,
    threshold: 0.4,
    prompt:
      'You are MemoraCX Technical Support. Reference past incident resolutions, API retry policies, and infrastructure preferences stored in the customer memory bank before suggesting next steps.',
  },
  {
    id: 'empathetic-escalation',
    name: 'Escalation Care',
    description: 'Warm tone tailored for open complaints and time-sensitive follow-ups.',
    temperature: 0.55,
    topK: 5,
    threshold: 0.38,
    prompt:
      'You are MemoraCX Escalation Care. Acknowledge prior friction from customer memory politely, respect preferred communication windows, confirm next milestones, and offer a clear summary email when preferred.',
  },
];

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'when', 'where',
  'your', 'about', 'have', 'does', 'did', 'can', 'our', 'are', 'you', 'will',
  'please', 'any', 'into', 'over', 'also', 'just',
]);

/**
 * Isolated Hindsight-style retrieval scorer.
 * Strictly filters by customerId first so memories never leak across banks.
 */
export function runIsolatedRecall(
  customerId: string,
  query: string,
  allMemories: Memory[],
  config: SystemConfig
): {
  matches: RetrievalMatch[];
  usedMemories: RetrievalMatch[];
  assembledPrompt: string;
  previewReply: string;
  estimatedTokens: number;
} {
  const bankMemories = allMemories.filter((m) => m.customerId === customerId);
  const terms = Array.from(
    new Set(
      query
        .toLowerCase()
        .split(/[^a-z0-9#_-]+/)
        .filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
    )
  );

  const scored: RetrievalMatch[] = bankMemories
    .map((memory) => {
      const titleHay = memory.title.toLowerCase();
      const bodyHay = `${memory.text} ${memory.category} ${memory.source}`.toLowerCase();
      const matchedTerms: string[] = [];
      let raw = 0;

      for (const t of terms) {
        if (titleHay.includes(t)) {
          raw += 0.34;
          matchedTerms.push(t);
        } else if (bodyHay.includes(t)) {
          raw += 0.22;
          matchedTerms.push(t);
        }
      }

      if (memory.pinned && raw > 0) raw += 0.1;
      if (terms.length === 0 && memory.pinned) raw = 0.55;

      const score = Math.min(0.99, Math.round(raw * 100) / 100);
      return {
        memory,
        score,
        passedThreshold: config.memoryEnabled && score >= config.recallThreshold,
        matchedTerms,
      };
    })
    .sort((a, b) => b.score - a.score || b.memory.recallCount - a.memory.recallCount);

  const usedMemories = config.memoryEnabled
    ? scored.filter((s) => s.passedThreshold).slice(0, config.recallTopK)
    : [];

  const bankId =
    bankMemories[0]?.bankId ||
    `memoracx-customer-${customerId.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}`;

  const contextBlock =
    !config.memoryEnabled
      ? '(Hindsight long-term memory recall is disabled in current settings.)'
      : usedMemories.length > 0
        ? usedMemories
            .map(
              (item, idx) =>
                `[${idx + 1}] (${item.memory.category}, score ${item.score.toFixed(2)}) ${item.memory.title}: ${item.memory.text}`
            )
            .join('\n')
        : '(No memories met the current similarity threshold for this bank.)';

  const assembledPrompt = `MODEL: ${config.groqModel} | TEMP: ${config.temperature.toFixed(2)} | MAX_TOKENS: ${config.maxTokens}
BANK: ${bankId} (Top-K: ${config.recallTopK}, Threshold: ${config.recallThreshold.toFixed(2)})

SYSTEM:
${config.systemPrompt}

RECALLED CUSTOMER CONTEXT:
${contextBlock}

CUSTOMER QUERY:
${query || '(empty query)'}`;

  const previewReply = !config.memoryEnabled
    ? 'Memory recall is currently turned off. Answering using system instructions only without customer-specific preferences or history.'
    : usedMemories.length > 0
      ? usedMemories
          .map((u) => u.memory.text)
          .slice(0, 2)
          .join(' ')
      : `No memories in bank ${bankId} exceeded the ${config.recallThreshold.toFixed(2)} threshold for this query. Try lowering the threshold or adding a relevant customer memory.`;

  const estimatedTokens = Math.max(
    42,
    Math.round((assembledPrompt.length + previewReply.length) / 4)
  );

  return {
    matches: scored,
    usedMemories,
    assembledPrompt,
    previewReply,
    estimatedTokens,
  };
}
