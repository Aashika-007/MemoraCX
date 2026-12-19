import type { User } from 'firebase/auth';
import { auth } from './firebase';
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
  groqConfigured?: boolean;
  allowedModels?: SystemConfig['groqModel'][];
  hindsightConfigured?: boolean;
  hindsightKbConfigured?: boolean;
  hindsightHasApiKey?: boolean;
  hindsightHasBaseUrl?: boolean;
  knowledgeBankId?: string;
  embeddingConfigured?: boolean;
  embeddingProvider?: string;
  trustedKbDocs?: number;
  trustedKbReadyDocs?: number;
  trustedKbChunks?: number;
  ready?: boolean;
  isAdmin: boolean;
}

export interface ServerRecalledMemory {
  memory: Memory;
  score: number;
  passedThreshold: boolean;
  matchedTerms: string[];
  origin: 'hindsight-live' | 'firestore-isolated';
}

export interface SafeSourceReference {
  id: string;
  title: string;
  category: string;
  reference?: string;
}

export interface SafeMemoryRef {
  id: string;
  category: MemoryCategory;
  title: string;
}

export interface ExtractedMemoryCandidate {
  category: MemoryCategory;
  title: string;
  text: string;
  confidence: number;
}

export interface AiRespondResult {
  reply: string;
  status: 'ok' | 'insufficient_knowledge';
  sources: SafeSourceReference[];
  recalledMemoryRefs: SafeMemoryRef[];
  autoCategory?: ConversationCategory;
  insufficientKnowledge?: boolean;
  extraction: {
    shouldRetain: boolean;
    reason?: string;
    memories: ExtractedMemoryCandidate[];
    extractor?: 'groq-live' | 'heuristic-selective';
  };
  // Admin-only operational fields (omitted by server for non-admin customer calls)
  provider?: 'groq-live' | 'local-grounded-preview';
  model?: SystemConfig['groqModel'];
  bankId?: string;
  recallSource?: 'hindsight-live' | 'firestore-isolated';
  matches?: ServerRecalledMemory[];
  usedMemories?: ServerRecalledMemory[];
  assembledPrompt?: string;
  estimatedTokens?: number;
  latencyMs?: number;
  hindsightRetainStatus?: 'retained' | 'skipped' | 'not-configured' | 'failed';
  embeddingProvider?: string;
  warnings?: string[];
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

export interface AdminSessionProfile {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  role: 'admin';
  isAdmin: true;
  orgId: string;
  adminSource: 'custom-claim' | 'allowlist' | 'firestore';
}

export type AdminSessionResult =
  | { ok: true; profile: AdminSessionProfile }
  | { ok: false; status: number; error: string };

/**
 * Verifies administrator privileges strictly against the protected backend
 * `GET /api/admin/me` endpoint. Retries once with a forced token refresh on 401
 * to gracefully recover from expired cached tokens on page reload.
 */
export async function fetchAdminSession(
  user?: User | null,
  forceRefresh = false
): Promise<AdminSessionResult> {
  const activeUser = user ?? auth.currentUser;
  if (!activeUser) {
    return { ok: false, status: 401, error: 'Authentication required.' };
  }

  const requestOnce = async (refresh: boolean): Promise<AdminSessionResult> => {
    const token = await activeUser.getIdToken(refresh);
    const res = await fetch('/api/admin/me', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: 'no-store',
    });

    if (res.ok) {
      const data = (await res.json()) as Partial<AdminSessionProfile>;
      if (data && data.isAdmin === true && data.role === 'admin' && typeof data.uid === 'string') {
        return {
          ok: true,
          profile: {
            uid: data.uid,
            email: typeof data.email === 'string' ? data.email : '',
            emailVerified: data.emailVerified === true,
            displayName: typeof data.displayName === 'string' ? data.displayName : 'Administrator',
            role: 'admin',
            isAdmin: true,
            orgId: typeof data.orgId === 'string' ? data.orgId : '',
            adminSource:
              data.adminSource === 'custom-claim' || data.adminSource === 'firestore'
                ? data.adminSource
                : 'allowlist',
          },
        };
      }
      return { ok: false, status: 403, error: 'Administrator privileges required.' };
    }

    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    return {
      ok: false,
      status: res.status,
      error: errBody.error || (res.status === 403 ? 'Administrator privileges required.' : 'Authentication required.'),
    };
  };

  try {
    const first = await requestOnce(forceRefresh);
    if (!first.ok && first.status === 401 && !forceRefresh) {
      return await requestOnce(true);
    }
    return first;
  } catch {
    return {
      ok: false,
      status: 0,
      error: 'Unable to verify administrator session with the server.',
    };
  }
}

export async function fetchAiStatus(): Promise<AiIntegrationStatus> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/ai/status', { headers });
  if (!res.ok) {
    throw new Error(`Status check failed (HTTP ${res.status})`);
  }
  return (await res.json()) as AiIntegrationStatus;
}

/**
 * Customer-facing support pipeline call.
 * Sends ONLY the user's message, recent turns, and autoRetain flag; the server
 * derives identity, organization, memories, and verified KB docs authoritatively.
 */
export async function runCustomerAiSupport(input: {
  message: string;
  history: ChatMessage[];
  autoRetain?: boolean;
}): Promise<AiRespondResult> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/ai/respond', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      message: input.message,
      history: input.history.slice(-10).map((m) => ({
        role: m.role,
        content: m.content,
      })),
      autoRetain: input.autoRetain !== false,
    }),
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `AI pipeline error (HTTP ${res.status})`);
  }

  return (await res.json()) as AiRespondResult;
}

/**
 * Administrator AI support console / playground pipeline call.
 * Memories and knowledge-base context are retrieved authoritatively on the server;
 * only target customerId and model/prompt tuning settings are submitted here.
 */
export async function runAiSupportPipeline(input: {
  customerId: string;
  message: string;
  history: ChatMessage[];
  config: SystemConfig;
  autoRetain?: boolean;
}): Promise<AiRespondResult> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/ai/respond', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      customerId: input.customerId,
      message: input.message,
      history: input.history.slice(-10).map((m) => ({
        role: m.role,
        content: m.content,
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
  bankId?: string;
  retained: boolean;
  provider?: 'hindsight-live' | 'not-configured';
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
  chunkId?: string;
  heading: string;
  text?: string;
  excerpt?: string;
  page?: number;
  section?: string;
  reference?: string;
  score: number;
  embeddingProvider?: string;
}

export interface KbVectorSearchResult {
  matches: KbVectorSearchMatch[];
  embeddingProvider?: string;
  searchMode?: 'hindsight-kb' | 'local-indexed';
  bankId?: string;
  latencyMs?: number;
  warning?: string;
}

export interface KbUploadResult {
  docId: string;
  storageKey: string;
  originalFileName: string;
  title: string;
  category: KnowledgeDoc['category'];
  fileType: 'PDF' | 'DOCX' | 'TXT';
  mimeType: string;
  sizeBytes: number;
  orgId: string;
  bankId: string;
  uploaderId: string;
  hindsightDocId?: string;
  operationId?: string;
  processingStatus: 'Pending' | 'Processing' | 'Ready' | 'Failed';
  processingError?: string;
  ingestMode: 'hindsight-kb' | 'local-indexed';
  previewText: string;
  chunks: KnowledgeChunk[];
  chunkCount: number;
  tokenCount: number;
  embeddingProvider: string;
  latencyMs: number;
}

export interface KbDocStatusResult {
  docId: string;
  bankId: string;
  processingStatus: 'Pending' | 'Processing' | 'Ready' | 'Failed';
  processingError?: string;
  previewText?: string;
  passageCount?: number;
  configured: boolean;
}

export interface KbDocPreviewResult {
  docId: string;
  bankId: string;
  processingStatus: 'Pending' | 'Processing' | 'Ready' | 'Failed';
  previewText: string;
  passages: Array<{ text: string; page?: number; section?: string }>;
}

/**
 * Uploads a validated binary PDF, DOCX, or TXT file via multipart/form-data
 * with real upload progress tracking (`0–100%`).
 */
export async function uploadKnowledgeFileMultipart(
  file: File,
  meta: { title: string; category: string },
  onProgress?: (percent: number) => void
): Promise<KbUploadResult> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in required to upload knowledge base documents.');
  }
  const token = await user.getIdToken();

  return new Promise<KbUploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/kb/upload', true);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && onProgress) {
        onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
      }
    };

    xhr.onload = () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(xhr.responseText || '{}') as Record<string, unknown>;
      } catch {
        body = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve(body as unknown as KbUploadResult);
      } else {
        reject(new Error(String(body.error || `Upload failed (HTTP ${xhr.status})`)));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading document.'));
    };

    const form = new FormData();
    form.append('file', file);
    if (meta.title.trim()) form.append('title', meta.title.trim());
    if (meta.category.trim()) form.append('category', meta.category.trim());
    xhr.send(form);
  });
}

export async function checkKnowledgeDocStatus(
  docId: string,
  refs?: { hindsightDocId?: string; operationId?: string }
): Promise<KbDocStatusResult> {
  const headers = await getBearerHeaders();
  const params = new URLSearchParams();
  if (refs?.hindsightDocId) params.set('hindsightDocId', refs.hindsightDocId);
  if (refs?.operationId) params.set('operationId', refs.operationId);
  const qs = params.toString() ? `?${params.toString()}` : '';
  const res = await fetch(`/api/kb/documents/${encodeURIComponent(docId)}/status${qs}`, {
    headers,
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `Status check failed (HTTP ${res.status})`);
  }
  return (await res.json()) as KbDocStatusResult;
}

export async function fetchKnowledgeDocPreview(
  docId: string,
  hindsightDocId?: string
): Promise<KbDocPreviewResult> {
  const headers = await getBearerHeaders();
  const qs = hindsightDocId ? `?hindsightDocId=${encodeURIComponent(hindsightDocId)}` : '';
  const res = await fetch(`/api/kb/documents/${encodeURIComponent(docId)}/preview${qs}`, {
    headers,
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `Preview fetch failed (HTTP ${res.status})`);
  }
  return (await res.json()) as KbDocPreviewResult;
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
  const readyDocs = docs.filter(
    (d) => (d.processingStatus ?? (d.status === 'Indexed' ? 'Ready' : 'Failed')) === 'Ready'
  );
  const flattenedChunks = readyDocs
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
        page: chunk.page,
        section: chunk.section,
        embedding: chunk.embedding,
      }))
    )
    .slice(0, 200);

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
    status: d.status,
    processingStatus: d.processingStatus,
    processingError: d.processingError,
    storageKey: d.storageKey,
    hindsightDocId: d.hindsightDocId,
    operationId: d.operationId,
    chunks: d.chunks.slice(0, 40).map((c) => ({
      id: c.id,
      index: c.index,
      heading: c.heading,
      text: c.text,
      tokenCount: c.tokenCount,
      page: c.page,
      section: c.section,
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

export async function removeTrustedKnowledgeDoc(
  docId: string,
  hindsightDocId?: string
): Promise<void> {
  const headers = await getBearerHeaders();
  const qs = hindsightDocId ? `?hindsightDocId=${encodeURIComponent(hindsightDocId)}` : '';
  const res = await fetch(`/api/kb/${encodeURIComponent(docId)}${qs}`, {
    method: 'DELETE',
    headers,
  });
  if (!res.ok) {
    throw new Error(`Trusted KB removal failed (HTTP ${res.status})`);
  }
}
