import {
  searchKnowledgeVectors,
  type KbChunkInput,
  type KbVectorMatch,
} from './kbVectorEngine.js';

/**
 * Trusted server-side Knowledge Base registry.
 * Populated exclusively by verified administrators via /api/kb/index or /api/kb/sync.
 * Customer-facing routes retrieve company knowledge exclusively from this store
 * rather than accepting arbitrary client-submitted policy text.
 */
const MAX_DOCS = 100;
const MAX_CHUNKS_PER_DOC = 40;
const trustedDocs = new Map<string, KbChunkInput[]>();

export function setTrustedDocChunks(docId: string, chunks: KbChunkInput[]): void {
  const safeDocId = docId.trim().slice(0, 128);
  if (!safeDocId) return;

  if (!trustedDocs.has(safeDocId) && trustedDocs.size >= MAX_DOCS) {
    const oldestKey = trustedDocs.keys().next().value;
    if (oldestKey) trustedDocs.delete(oldestKey);
  }

  trustedDocs.set(
    safeDocId,
    chunks.slice(0, MAX_CHUNKS_PER_DOC).map((c) => ({
      ...c,
      docId: safeDocId,
    }))
  );
}

export function deleteTrustedDocChunks(docId: string): boolean {
  return trustedDocs.delete(docId.trim().slice(0, 128));
}

export function getAllTrustedChunks(): KbChunkInput[] {
  const out: KbChunkInput[] = [];
  for (const list of trustedDocs.values()) {
    for (const chunk of list) {
      out.push(chunk);
    }
  }
  return out;
}

export function getTrustedKbStats(): { docCount: number; chunkCount: number } {
  let chunkCount = 0;
  for (const list of trustedDocs.values()) {
    chunkCount += list.length;
  }
  return { docCount: trustedDocs.size, chunkCount };
}

export async function searchTrustedKnowledge(
  query: string,
  topK = 4,
  minScore = 0.2
): Promise<{ matches: KbVectorMatch[]; embeddingProvider: string }> {
  const chunks = getAllTrustedChunks();
  if (chunks.length === 0) {
    return { matches: [], embeddingProvider: 'local-dense-hash' };
  }
  return searchKnowledgeVectors(query, chunks, topK, minScore);
}
