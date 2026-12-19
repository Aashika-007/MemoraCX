import {
  searchKnowledgeVectors,
  type KbChunkInput,
  type KbVectorMatch,
} from './kbVectorEngine.js';
import { getDefaultOrgId, normalizeOrgId } from './firestoreRest.js';
import { buildOrgKnowledgeBankId, type KbProcessingStatus } from './hindsightKbClient.js';

export interface StoredOrgDoc {
  orgId: string;
  bankId: string;
  docId: string;
  title: string;
  originalFileName?: string;
  storageKey?: string;
  hindsightDocId?: string;
  operationId?: string;
  processingStatus: KbProcessingStatus;
  processingError?: string;
  previewText?: string;
  chunks: KbChunkInput[];
}

/**
 * Organization-scoped trusted server-side Knowledge Base registry.
 * Populated exclusively by verified administrators via /api/kb/upload,
 * /api/kb/index, or /api/kb/sync.
 *
 * CRITICAL: Only documents with `processingStatus === 'Ready'` are permitted
 * to participate in customer-support search or AI retrieval.
 */
const MAX_DOCS = 100;
const MAX_CHUNKS_PER_DOC = 40;
const trustedDocs = new Map<string, StoredOrgDoc>();

function buildStoreKey(orgId: string, docId: string): string {
  return `${normalizeOrgId(orgId)}::${docId.trim().slice(0, 128)}`;
}

export function setTrustedDocChunks(
  docId: string,
  chunks: KbChunkInput[],
  orgId?: string,
  meta?: {
    title?: string;
    originalFileName?: string;
    storageKey?: string;
    hindsightDocId?: string;
    operationId?: string;
    processingStatus?: KbProcessingStatus;
    processingError?: string;
    previewText?: string;
  }
): void {
  const safeDocId = docId.trim().slice(0, 128);
  const safeOrgId = normalizeOrgId(orgId || getDefaultOrgId());
  if (!safeDocId) return;

  const key = buildStoreKey(safeOrgId, safeDocId);
  if (!trustedDocs.has(key) && trustedDocs.size >= MAX_DOCS) {
    const oldestKey = trustedDocs.keys().next().value;
    if (oldestKey) trustedDocs.delete(oldestKey);
  }

  const normalizedChunks = chunks.slice(0, MAX_CHUNKS_PER_DOC).map((c) => ({
    ...c,
    docId: safeDocId,
  }));

  trustedDocs.set(key, {
    orgId: safeOrgId,
    bankId: buildOrgKnowledgeBankId(safeOrgId),
    docId: safeDocId,
    title: meta?.title || normalizedChunks[0]?.docTitle || 'Company Document',
    originalFileName: meta?.originalFileName,
    storageKey: meta?.storageKey,
    hindsightDocId: meta?.hindsightDocId,
    operationId: meta?.operationId,
    processingStatus: meta?.processingStatus ?? 'Ready',
    processingError: meta?.processingError,
    previewText: meta?.previewText ?? normalizedChunks.slice(0, 2).map((c) => c.text).join('\n\n').slice(0, 1200),
    chunks: normalizedChunks,
  });
}

export function getTrustedDoc(docId: string, orgId?: string): StoredOrgDoc | null {
  const safeOrgId = normalizeOrgId(orgId || getDefaultOrgId());
  return trustedDocs.get(buildStoreKey(safeOrgId, docId)) ?? null;
}

export function updateTrustedDocStatus(
  docId: string,
  orgId: string,
  updates: {
    processingStatus: KbProcessingStatus;
    processingError?: string;
    previewText?: string;
  }
): StoredOrgDoc | null {
  const safeOrgId = normalizeOrgId(orgId);
  const key = buildStoreKey(safeOrgId, docId);
  const existing = trustedDocs.get(key);
  if (!existing) return null;
  const next: StoredOrgDoc = {
    ...existing,
    processingStatus: updates.processingStatus,
    processingError: updates.processingError,
    ...(updates.previewText !== undefined ? { previewText: updates.previewText } : {}),
  };
  trustedDocs.set(key, next);
  return next;
}

export function deleteTrustedDocChunks(docId: string, orgId?: string): boolean {
  const safeOrgId = normalizeOrgId(orgId || getDefaultOrgId());
  return trustedDocs.delete(buildStoreKey(safeOrgId, docId));
}

export function getReadyDocIdsForOrg(orgId?: string): Set<string> {
  const safeOrgId = normalizeOrgId(orgId || getDefaultOrgId());
  const ready = new Set<string>();
  for (const entry of trustedDocs.values()) {
    if (entry.orgId === safeOrgId && entry.processingStatus === 'Ready') {
      ready.add(entry.docId);
      if (entry.hindsightDocId) ready.add(entry.hindsightDocId);
    }
  }
  return ready;
}

export function getTrustedChunksForOrg(orgId?: string): KbChunkInput[] {
  const safeOrgId = normalizeOrgId(orgId || getDefaultOrgId());
  const out: KbChunkInput[] = [];
  for (const entry of trustedDocs.values()) {
    if (entry.orgId !== safeOrgId) continue;
    // STRICT GATE: only Ready documents participate in search or AI retrieval
    if (entry.processingStatus !== 'Ready') continue;
    for (const chunk of entry.chunks) {
      out.push(chunk);
    }
  }
  return out;
}

export function getTrustedKbStats(orgId?: string): {
  docCount: number;
  readyCount: number;
  chunkCount: number;
} {
  const safeOrgId = orgId ? normalizeOrgId(orgId) : null;
  let docCount = 0;
  let readyCount = 0;
  let chunkCount = 0;
  for (const entry of trustedDocs.values()) {
    if (safeOrgId && entry.orgId !== safeOrgId) continue;
    docCount += 1;
    if (entry.processingStatus === 'Ready') {
      readyCount += 1;
      chunkCount += entry.chunks.length;
    }
  }
  return { docCount, readyCount, chunkCount };
}

export async function searchTrustedKnowledge(
  query: string,
  topK = 4,
  minScore = 0.2,
  orgId?: string
): Promise<{ matches: KbVectorMatch[]; embeddingProvider: string }> {
  const chunks = getTrustedChunksForOrg(orgId);
  if (chunks.length === 0) {
    return { matches: [], embeddingProvider: 'local-dense-hash' };
  }
  return searchKnowledgeVectors(query, chunks, topK, minScore);
}

/** Test-only helper to reset in-memory registry cleanly. */
export function clearTrustedKbStoreForTests(): void {
  trustedDocs.clear();
}
