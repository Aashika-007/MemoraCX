import { auth } from './firebase';
import type { KnowledgeMatch } from './knowledgeEngine';
import type {
  ChatMessage,
  ConversationCategory,
  KnowledgeChunk,
  KnowledgeDoc,
  Memory,
  MemoryCategory,
  SystemConfig,
} from '../types/memoracx';

export interface AiIntegrationStatus {
  groqConfigured: boolean;
  allowedModels: SystemConfig['groqModel'][];
  hindsightConfigured: boolean;
  hindsightHasApiKey: boolean;
  hindsightHasBaseUrl: boolean;
  embeddingConfigured?: boolean;
  embeddingProvider?: string;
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
  autoCategory?: ConversationCategory;
  insufficientKnowledge?: boolean;
  embeddingProvider?: string;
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

export interface KbIndexResult {
  docId: string;
  chunkCount: number;
  tokenCount: number;
  embeddingProvider: string;
  chunks: KnowledgeChunk[];
  latencyMs: number;
}

export interface KbVectorSearchMatch {
  docId: string;
  docTitle: string;
  category: string;
  chunkId: string;
  heading: string;
  text: string;
  score: number;
  embeddingProvider: string;
}

export interface KbVectorSearchResult {
  matches: KbVectorSearchMatch[];
  embeddingProvider: string;
  latencyMs: number;
}

export async function indexKnowledgeDocument(input: {
  docId: string;
  title: string;
  category: string;
  text: string;
}): Promise<KbIndexResult> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/kb/index', {
    method: 'POST',
    headers,
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `Document indexing failed (HTTP ${res.status})`);
  }
  return (await res.json()) as KbIndexResult;
}

export async function searchKnowledgeVectorIndex(
  query: string,
  docs: KnowledgeDoc[],
  topK = 4
): Promise<KbVectorSearchResult> {
  const headers = await getBearerHeaders();
  const flattenedChunks = docs
    .flatMap((doc) =>
      doc.chunks.map((chunk) => ({
        id: chunk.id,
        docId: doc.id,
        docTitle: doc.title,
        category: doc.category,
        index: chunk.index,
        heading: chunk.heading,
        text: chunk.text,
        tokenCount: chunk.tokenCount,
        embedding: chunk.embedding,
      }))
    )
    .slice(0, 300);

  const res = await fetch('/api/kb/search', {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, topK, chunks: flattenedChunks }),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `Vector search failed (HTTP ${res.status})`);
  }
  return (await res.json()) as KbVectorSearchResult;
}

export async function syncTrustedKnowledgeBase(docs: KnowledgeDoc[]): Promise<void> {
  const headers = await getBearerHeaders();
  const payloadDocs = docs.slice(0, 100).map((d) => ({
    id: d.id,
    title: d.title,
    category: d.category,
    chunks: d.chunks.slice(0, 40).map((c) => ({
      id: c.id,
      index: c.index,
      heading: c.heading,
      text: c.text,
      tokenCount: c.tokenCount,
      embedding: c.embedding,
    })),
  }));

  const res = await fetch('/api/kb/sync', {
    method: 'POST',
    headers,
    body: JSON.stringify({ docs: payloadDocs }),
  });
  if (!res.ok) {
    throw new Error(`Trusted KB sync failed (HTTP ${res.status})`);
  }
}

export async function removeTrustedKnowledgeDoc(docId: string): Promise<void> {
  const headers = await getBearerHeaders();
  const res = await fetch(`/api/kb/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
    headers,
  });
  if (!res.ok) {
    throw new Error(`Trusted KB removal failed (HTTP ${res.status})`);
  }
}
