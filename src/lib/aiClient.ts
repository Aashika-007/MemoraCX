import { auth } from './firebase';
import type { KnowledgeMatch } from './knowledgeEngine';
import type { ChatMessage, Memory, MemoryCategory, SystemConfig } from '../types/memoracx';

export interface AiIntegrationStatus {
  groqConfigured: boolean;
  allowedModels: SystemConfig['groqModel'][];
  hindsightConfigured: boolean;
  hindsightHasApiKey: boolean;
  hindsightHasBaseUrl: boolean;
  isAdmin: boolean;
}

export interface ServerRecalledMemory {
  memory: Memory;
  score: number;
  passedThreshold: boolean;
  matchedTerms: string[];
  origin: 'hindsight-live' | 'firestore-isolated';
}

export interface ExtractedMemoryCandidate {
  category: MemoryCategory;
  title: string;
  text: string;
  confidence: number;
}

export interface AiRespondResult {
  reply: string;
  provider: 'groq-live' | 'local-grounded-preview';
  model: SystemConfig['groqModel'];
  bankId: string;
  recallSource: 'hindsight-live' | 'firestore-isolated';
  matches: ServerRecalledMemory[];
  usedMemories: ServerRecalledMemory[];
  assembledPrompt: string;
  estimatedTokens: number;
  latencyMs: number;
  extraction: {
    shouldRetain: boolean;
    reason: string;
    memories: ExtractedMemoryCandidate[];
    extractor: 'groq-live' | 'heuristic-selective';
  };
  hindsightRetainStatus: 'retained' | 'skipped' | 'not-configured' | 'failed';
  warnings: string[];
}

async function getBearerHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in required to invoke the AI support pipeline.');
  }
  const token = await user.getIdToken();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

export async function fetchAiStatus(): Promise<AiIntegrationStatus> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/ai/status', { headers });
  if (!res.ok) {
    throw new Error(`Status check failed (HTTP ${res.status})`);
  }
  return (await res.json()) as AiIntegrationStatus;
}

export async function runAiSupportPipeline(input: {
  customerId: string;
  customerName: string;
  message: string;
  history: ChatMessage[];
  memories: Memory[];
  knowledgeMatches: KnowledgeMatch[];
  config: SystemConfig;
  autoRetain?: boolean;
}): Promise<AiRespondResult> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/ai/respond', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      customerId: input.customerId,
      customerName: input.customerName,
      message: input.message,
      history: input.history.slice(-10).map((m) => ({
        role: m.role,
        content: m.content,
      })),
      memories: input.memories.filter((m) => m.customerId === input.customerId),
      knowledgeContext: input.knowledgeMatches.slice(0, 4).map((km) => ({
        title: km.doc.title,
        category: km.doc.category,
        text: km.chunk.text,
        score: km.score,
      })),
      config: {
        groqModel: input.config.groqModel,
        temperature: input.config.temperature,
        maxTokens: input.config.maxTokens,
        systemPrompt: input.config.systemPrompt,
        recallTopK: input.config.recallTopK,
        recallThreshold: input.config.recallThreshold,
        memoryEnabled: input.config.memoryEnabled,
      },
      autoRetain: input.autoRetain !== false,
    }),
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `AI pipeline error (HTTP ${res.status})`);
  }

  return (await res.json()) as AiRespondResult;
}

export async function syncMemoryToHindsight(input: {
  customerId: string;
  category: MemoryCategory;
  title: string;
  text: string;
  source: string;
}): Promise<{
  bankId: string;
  retained: boolean;
  provider: 'hindsight-live' | 'not-configured';
  error?: string;
}> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/ai/retain', {
    method: 'POST',
    headers,
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `Hindsight sync failed (HTTP ${res.status})`);
  }
  return res.json();
}
