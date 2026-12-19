import { normalizeOrgId } from './firestoreRest.js';
import { getValidatedHindsightBaseUrl } from './hindsightClient.js';

export type KbProcessingStatus = 'Pending' | 'Processing' | 'Ready' | 'Failed';

export interface HindsightIngestResult {
  success: boolean;
  configured: boolean;
  bankId: string;
  documentId?: string;
  operationId?: string;
  unchanged?: boolean;
  processingStatus: KbProcessingStatus;
  error?: string;
}

export interface HindsightStatusResult {
  configured: boolean;
  processingStatus: KbProcessingStatus;
  error?: string;
  previewText?: string;
  passageCount?: number;
}

export interface HindsightSearchPassage {
  docId: string;
  docTitle: string;
  category: string;
  chunkId: string;
  heading: string;
  text: string;
  score: number;
  page?: number;
  section?: string;
  embeddingProvider: string;
}

/**
 * Generates an organization Knowledge Bank ID guaranteed NOT to collide with
 * customer-specific memory banks (`memoracx-customer-<uid>`).
 */
export function buildOrgKnowledgeBankId(orgId: string): string {
  const safe = normalizeOrgId(orgId);
  return `memoracx-kb-${safe}`.slice(0, 160);
}

function getHindsightAuth(): { baseUrl: string; apiKey: string } | null {
  const baseUrl = getValidatedHindsightBaseUrl();
  const apiKey = (process.env.HINDSIGHT_API_KEY || '').trim();
  if (!baseUrl || !apiKey) return null;
  return { baseUrl, apiKey };
}

export function isHindsightKbConfigured(): boolean {
  return getHindsightAuth() !== null;
}

export function mapHindsightStatus(rawStatus: unknown): KbProcessingStatus {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'completed' || s === 'succeeded' || s === 'success' || s === 'ready' || s === 'done' || s === 'indexed') {
    return 'Ready';
  }
  if (s === 'failed' || s === 'error' || s === 'cancelled' || s === 'canceled') {
    return 'Failed';
  }
  if (s === 'running' || s === 'processing' || s === 'in_progress' || s === 'indexing') {
    return 'Processing';
  }
  return 'Pending';
}

/**
 * Ensures the organization's isolated Knowledge Bank exists in Hindsight.
 * Uses `POST /v1/default/knowledge-banks` with `{ bank_id }`.
 */
export async function ensureHindsightKnowledgeBank(bankId: string): Promise<boolean> {
  const auth = getHindsightAuth();
  if (!auth) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${auth.baseUrl}/v1/default/knowledge-banks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${auth.apiKey}`,
      },
      body: JSON.stringify({ bank_id: bankId }),
      signal: controller.signal,
    });
    // 200/201 created or 409 already exists are both healthy states
    return res.ok || res.status === 409;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Forwards a validated binary document file to Hindsight's Knowledge Bank
 * multipart ingestion endpoint: `/v1/default/knowledge-banks/{bank_id}/files/ingest`.
 */
export async function ingestFileToHindsightKb(input: {
  bankId: string;
  fileBuffer: Buffer;
  storageKey: string;
  originalFileName: string;
  mimeType: string;
  docId: string;
  title: string;
  category: string;
  orgId: string;
}): Promise<HindsightIngestResult> {
  const auth = getHindsightAuth();
  if (!auth) {
    return {
      success: false,
      configured: false,
      bankId: input.bankId,
      processingStatus: 'Pending',
    };
  }

  await ensureHindsightKnowledgeBank(input.bankId);

  const endpoint = `${auth.baseUrl}/v1/default/knowledge-banks/${encodeURIComponent(
    input.bankId
  )}/files/ingest`;

  const form = new FormData();
  const blob = new Blob([new Uint8Array(input.fileBuffer)], { type: input.mimeType });
  form.append('files', blob, input.storageKey);
  form.append(
    'request',
    JSON.stringify({
      document_id: input.docId,
      metadata: {
        doc_id: input.docId,
        org_id: input.orgId,
        title: input.title,
        original_filename: input.originalFileName,
        category: input.category,
        storage_key: input.storageKey,
      },
    })
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.apiKey}`,
      },
      body: form,
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        success: false,
        configured: true,
        bankId: input.bankId,
        processingStatus: 'Failed',
        error: `Knowledge bank ingestion returned HTTP ${res.status}.`,
      };
    }

    const data = (await res.json()) as {
      document_ids?: string[];
      operation_ids?: string[];
      unchanged_document_ids?: string[];
    };

    const docId = data.document_ids?.[0] || data.unchanged_document_ids?.[0] || input.docId;
    const operationId = data.operation_ids?.[0];
    const unchanged = Boolean(
      !data.document_ids?.length && data.unchanged_document_ids?.length
    );

    return {
      success: true,
      configured: true,
      bankId: input.bankId,
      documentId: docId,
      operationId,
      unchanged,
      processingStatus: unchanged ? 'Ready' : operationId ? 'Pending' : 'Processing',
    };
  } catch {
    return {
      success: false,
      configured: true,
      bankId: input.bankId,
      processingStatus: 'Failed',
      error: 'Unable to reach Hindsight Knowledge Bank ingestion service.',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks Hindsight background operation status and/or document status endpoint.
 */
export async function checkHindsightKbStatus(input: {
  bankId: string;
  operationId?: string;
  documentId?: string;
}): Promise<HindsightStatusResult> {
  const auth = getHindsightAuth();
  if (!auth) {
    return { configured: false, processingStatus: 'Pending' };
  }

  // 1) Prefer operation status endpoint when an operationId is available
  if (input.operationId) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const opUrl = `${auth.baseUrl}/v1/default/knowledge-banks/${encodeURIComponent(
        input.bankId
      )}/operations/${encodeURIComponent(input.operationId)}`;
      const res = await fetch(opUrl, {
        headers: { Authorization: `Bearer ${auth.apiKey}` },
        signal: controller.signal,
      });
      if (res.ok) {
        const data = (await res.json()) as {
          status?: string;
          state?: string;
          error?: string;
          error_message?: string;
        };
        const status = mapHindsightStatus(data.status || data.state);
        if (status === 'Failed') {
          return {
            configured: true,
            processingStatus: 'Failed',
            error: String(data.error_message || data.error || 'Document processing failed.').slice(0, 400),
          };
        }
        if (status !== 'Ready') {
          return { configured: true, processingStatus: status };
        }
      }
    } catch {
      // Fall through to document check
    } finally {
      clearTimeout(timer);
    }
  }

  // 2) Verify document state & passage count when documentId is available
  if (input.documentId) {
    const doc = await getHindsightKbDocument(input.bankId, input.documentId);
    if (doc) {
      return {
        configured: true,
        processingStatus: doc.processingStatus,
        error: doc.error,
        previewText: doc.previewText,
        passageCount: doc.passages.length,
      };
    }
  }

  return {
    configured: true,
    processingStatus: 'Processing',
  };
}

/**
 * Fetches a document's metadata and passages from Hindsight Knowledge Bank.
 */
export async function getHindsightKbDocument(
  bankId: string,
  documentId: string
): Promise<{
  processingStatus: KbProcessingStatus;
  error?: string;
  previewText: string;
  passages: Array<{ text: string; page?: number; section?: string }>;
} | null> {
  const auth = getHindsightAuth();
  if (!auth) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const url = `${auth.baseUrl}/v1/default/knowledge-banks/${encodeURIComponent(
      bankId
    )}/documents/${encodeURIComponent(documentId)}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${auth.apiKey}` },
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const data = (await res.json()) as {
      status?: string;
      state?: string;
      error?: string;
      passages?: Array<{
        text?: string;
        content?: string;
        page?: number;
        page_number?: number;
        section?: string;
        heading?: string;
      }>;
      chunks?: Array<{
        text?: string;
        content?: string;
        page?: number;
        page_number?: number;
        section?: string;
        heading?: string;
      }>;
    };

    const rawPassages = data.passages || data.chunks || [];
    const passages = rawPassages
      .map((p) => ({
        text: String(p.text || p.content || '').slice(0, 2000),
        page: typeof p.page === 'number' ? p.page : typeof p.page_number === 'number' ? p.page_number : undefined,
        section: typeof p.section === 'string' ? p.section.slice(0, 120) : typeof p.heading === 'string' ? p.heading.slice(0, 120) : undefined,
      }))
      .filter((p) => p.text.trim().length > 0);

    const status = data.status || data.state
      ? mapHindsightStatus(data.status || data.state)
      : passages.length > 0
        ? 'Ready'
        : 'Processing';

    return {
      processingStatus: status,
      error: data.error ? String(data.error).slice(0, 400) : undefined,
      previewText: passages.slice(0, 2).map((p) => p.text).join('\n\n').slice(0, 1200),
      passages,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Searches passages inside an organization's Hindsight Knowledge Bank using
 * `POST /v1/default/knowledge-banks/{bank_id}/search`.
 * Filters strictly to Ready documents when status metadata is present.
 */
export async function searchHindsightKb(
  bankId: string,
  query: string,
  topK = 4,
  allowedDocIds?: Set<string>
): Promise<{ configured: boolean; matches: HindsightSearchPassage[]; error?: string }> {
  const auth = getHindsightAuth();
  if (!auth) {
    return { configured: false, matches: [] };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const url = `${auth.baseUrl}/v1/default/knowledge-banks/${encodeURIComponent(
      bankId
    )}/search`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${auth.apiKey}`,
      },
      body: JSON.stringify({
        query: query.slice(0, 800),
        limit: topK,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        configured: true,
        matches: [],
        error: `Knowledge bank search returned HTTP ${res.status}.`,
      };
    }

    const data = (await res.json()) as {
      results?: Array<{
        id?: string;
        passage_id?: string;
        document_id?: string;
        doc_id?: string;
        title?: string;
        document_title?: string;
        filename?: string;
        text?: string;
        content?: string;
        score?: number;
        page?: number;
        page_number?: number;
        section?: string;
        heading?: string;
        status?: string;
        metadata?: Record<string, unknown>;
      }>;
      passages?: Array<Record<string, unknown>>;
    };

    const rawItems = data.results || (data.passages as typeof data.results) || [];
    const matches: HindsightSearchPassage[] = [];

    for (let i = 0; i < rawItems.length; i++) {
      const r = rawItems[i];
      if (!r) continue;
      // Exclude non-Ready documents whenever status metadata is reported
      if (r.status && mapHindsightStatus(r.status) !== 'Ready') continue;

      const docId = String(r.document_id || r.doc_id || r.metadata?.doc_id || `hs-doc-${i}`);
      if (allowedDocIds && allowedDocIds.size > 0 && !allowedDocIds.has(docId)) {
        continue;
      }

      const text = String(r.text || r.content || '').trim().slice(0, 2000);
      if (!text) continue;

      const page =
        typeof r.page === 'number'
          ? r.page
          : typeof r.page_number === 'number'
            ? r.page_number
            : typeof r.metadata?.page === 'number'
              ? (r.metadata.page as number)
              : undefined;
      const section =
        typeof r.section === 'string'
          ? r.section.slice(0, 120)
          : typeof r.heading === 'string'
            ? r.heading.slice(0, 120)
            : typeof r.metadata?.section === 'string'
              ? String(r.metadata.section).slice(0, 120)
              : undefined;
      const title = String(
        r.document_title ||
          r.title ||
          r.metadata?.title ||
          r.metadata?.original_filename ||
          r.filename ||
          'Company Document'
      ).slice(0, 140);
      const heading = section || (page ? `Page ${page}` : 'Passage');
      const rawScore = typeof r.score === 'number' ? r.score : 0.72;
      const score = Math.min(0.99, Math.max(0.01, Math.round(rawScore * 100) / 100));

      matches.push({
        docId,
        docTitle: title,
        category: String(r.metadata?.category || 'Policies').slice(0, 60),
        chunkId: String(r.passage_id || r.id || `${docId}-p${i + 1}`),
        heading,
        text,
        score,
        page,
        section,
        embeddingProvider: 'hindsight-kb',
      });
    }

    return {
      configured: true,
      matches: matches.sort((a, b) => b.score - a.score).slice(0, topK),
    };
  } catch {
    return {
      configured: true,
      matches: [],
      error: 'Unable to reach Hindsight Knowledge Bank search service.',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Deletes a document from an organization's Hindsight Knowledge Bank.
 */
export async function deleteHindsightKbDocument(
  bankId: string,
  documentId: string
): Promise<{ deleted: boolean; configured: boolean; error?: string }> {
  const auth = getHindsightAuth();
  if (!auth) {
    return { deleted: false, configured: false };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const url = `${auth.baseUrl}/v1/default/knowledge-banks/${encodeURIComponent(
      bankId
    )}/documents/${encodeURIComponent(documentId)}`;
    const res = await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${auth.apiKey}` },
      signal: controller.signal,
    });
    if (!res.ok && res.status !== 404) {
      return {
        deleted: false,
        configured: true,
        error: `Knowledge bank delete returned HTTP ${res.status}.`,
      };
    }
    return { deleted: true, configured: true };
  } catch {
    return {
      deleted: false,
      configured: true,
      error: 'Unable to reach Hindsight Knowledge Bank delete endpoint.',
    };
  } finally {
    clearTimeout(timer);
  }
}
