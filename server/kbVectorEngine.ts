import crypto from 'node:crypto';

export interface KbChunkInput {
  id: string;
  docId: string;
  docTitle: string;
  category: string;
  index: number;
  heading: string;
  text: string;
  tokenCount: number;
  page?: number;
  section?: string;
  embedding?: number[];
}

export interface KbVectorMatch {
  docId: string;
  docTitle: string;
  category: string;
  chunkId: string;
  heading: string;
  text: string;
  page?: number;
  section?: string;
  score: number;
  embeddingProvider: string;
}

const EMBED_DIMS = 96;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'when', 'where',
  'your', 'about', 'have', 'does', 'did', 'can', 'our', 'are', 'you', 'will',
  'please', 'any', 'into', 'over', 'also', 'just', 'how', 'who', 'was', 'were',
  'its', 'they', 'them', 'then', 'than', 'has', 'had', 'been', 'not', 'but',
]);

function normalizeVector(vec: number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (norm === 0) return vec;
  return vec.map((v) => Math.round((v / norm) * 10000) / 10000);
}

/**
 * Deterministic hashed token + character trigram dense vector embedding.
 * Provides consistent cosine-similarity semantic approximation even when
 * no external embedding API key is configured on the server.
 */
export function buildHashedDenseEmbedding(text: string): number[] {
  const vec = new Array<number>(EMBED_DIMS).fill(0);
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9#_-]+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));

  for (const token of tokens) {
    // Word-level hash bucket (higher weight)
    const wHash = crypto.createHash('sha256').update(`w:${token}`).digest();
    const wIdx = wHash.readUInt16BE(0) % EMBED_DIMS;
    const wSign = (wHash[2] & 1) === 0 ? 1 : -1;
    vec[wIdx] += wSign * 1.4;

    // Character trigram hashes for morphological similarity (e.g. refund/refunds)
    if (token.length >= 4) {
      for (let i = 0; i <= token.length - 3 && i < 12; i++) {
        const tri = token.slice(i, i + 3);
        const tHash = crypto.createHash('sha256').update(`t:${tri}`).digest();
        const tIdx = tHash.readUInt16BE(0) % EMBED_DIMS;
        const tSign = (tHash[2] & 1) === 0 ? 1 : -1;
        vec[tIdx] += tSign * 0.45;
      }
    }
  }

  return normalizeVector(vec);
}

/**
 * Generates an embedding via external provider when configured in server secrets
 * (EMBEDDING_API_KEY / OPENAI_API_KEY), or falls back transparently to compact
 * normalized local hashed embeddings.
 */
export async function generateEmbedding(text: string): Promise<{
  vector: number[];
  provider: 'openai-embedding' | 'local-dense-hash';
}> {
  const apiKey = (process.env.EMBEDDING_API_KEY || process.env.OPENAI_API_KEY || '').trim();
  const safeText = text.slice(0, 3500).trim();
  if (!safeText) {
    return { vector: new Array<number>(EMBED_DIMS).fill(0), provider: 'local-dense-hash' };
  }

  if (apiKey) {
    try {
      const model = (process.env.EMBEDDING_MODEL || 'text-embedding-3-small').trim();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch('https://api.openai.com/v1/embeddings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model, input: safeText }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (res.ok) {
        const data = (await res.json()) as {
          data?: Array<{ embedding?: number[] }>;
        };
        const rawVec = data.data?.[0]?.embedding;
        if (Array.isArray(rawVec) && rawVec.length > 0) {
          // Keep full vector if matching or downsample cleanly for compact Firestore storage
          return { vector: rawVec.slice(0, 256).map((n) => Math.round(n * 10000) / 10000), provider: 'openai-embedding' };
        }
      }
    } catch {
      // Fall through cleanly to local dense vector embedding
    }
  }

  return { vector: buildHashedDenseEmbedding(safeText), provider: 'local-dense-hash' };
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  if (denom === 0) return 0;
  return dot / denom;
}

/**
 * Splits raw document text into overlapping semantic chunks for vector indexing.
 */
export function chunkDocumentServer(
  docId: string,
  docTitle: string,
  category: string,
  rawText: string,
  maxChars = 480,
  overlapChars = 80
): Omit<KbChunkInput, 'embedding'>[] {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const blocks = normalized
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  const chunks: Omit<KbChunkInput, 'embedding'>[] = [];
  let buffer = '';
  let heading = `${docTitle} · Section 1`;

  const pushChunk = (text: string, label: string) => {
    const clean = text.trim();
    if (!clean) return;
    const index = chunks.length + 1;
    chunks.push({
      id: `${docId}-c${index}`,
      docId,
      docTitle,
      category,
      index,
      heading: label.slice(0, 100),
      text: clean.slice(0, 2000),
      tokenCount: Math.max(12, Math.round(clean.length / 4)),
    });
  };

  for (const block of blocks) {
    const isHeading =
      block.startsWith('#') ||
      (block.length < 72 && !block.endsWith('.') && blocks.length > 1);

    if (isHeading) {
      if (buffer) {
        pushChunk(buffer, heading);
        buffer = '';
      }
      heading = block.replace(/^#+\s*/, '').slice(0, 80);
      continue;
    }

    if ((buffer + '\n\n' + block).length > maxChars && buffer) {
      pushChunk(buffer, heading);
      const tail = buffer.length > overlapChars ? buffer.slice(-overlapChars).trim() : '';
      buffer = tail ? `${tail} ${block}` : block;
      heading = `${docTitle} · Section ${chunks.length + 2}`;
    } else {
      buffer = buffer ? `${buffer}\n\n${block}` : block;
    }
  }

  if (buffer) pushChunk(buffer, heading);
  return chunks.slice(0, 40);
}

/**
 * Hybrid vector + lexical retrieval over knowledge chunks.
 * Uses cosine similarity of dense embeddings blended with exact term bonus
 * so policy codes, PO rules, and natural questions all rank accurately.
 */
export async function searchKnowledgeVectors(
  query: string,
  chunks: KbChunkInput[],
  topK = 4,
  minScore = 0.22
): Promise<{ matches: KbVectorMatch[]; embeddingProvider: string }> {
  const safeQuery = query.trim();
  if (!safeQuery || chunks.length === 0) {
    return { matches: [], embeddingProvider: 'local-dense-hash' };
  }

  const { vector: queryVec, provider } = await generateEmbedding(safeQuery);
  const queryTerms = Array.from(
    new Set(
      safeQuery
        .toLowerCase()
        .split(/[^a-z0-9#_-]+/)
        .filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
    )
  );

  const scored: KbVectorMatch[] = [];
  for (const chunk of chunks) {
    const chunkVec =
      Array.isArray(chunk.embedding) && chunk.embedding.length > 0
        ? chunk.embedding
        : buildHashedDenseEmbedding(`${chunk.heading} ${chunk.text}`);

    const sameDims = chunkVec.length === queryVec.length;
    const vecSim = sameDims ? Math.max(0, cosineSimilarity(queryVec, chunkVec)) : 0;

    // Exact keyword boost for acronyms, SKU codes, SLA numbers, etc.
    const hay = `${chunk.docTitle} ${chunk.category} ${chunk.heading} ${chunk.text}`.toLowerCase();
    let lexHits = 0;
    for (const term of queryTerms) {
      if (hay.includes(term)) lexHits += 1;
    }
    const lexRatio = queryTerms.length > 0 ? lexHits / queryTerms.length : 0;
    const blended = Math.min(0.99, Math.round((vecSim * 0.55 + lexRatio * 0.6) * 100) / 100);

    if (blended >= minScore) {
      scored.push({
        docId: chunk.docId,
        docTitle: chunk.docTitle,
        category: chunk.category,
        chunkId: chunk.id,
        heading: chunk.heading,
        text: chunk.text,
        ...(typeof chunk.page === 'number' ? { page: chunk.page } : {}),
        ...(chunk.section ? { section: chunk.section } : {}),
        score: blended,
        embeddingProvider: provider,
      });
    }
  }

  return {
    matches: scored.sort((a, b) => b.score - a.score).slice(0, topK),
    embeddingProvider: provider,
  };
}

export function getEmbeddingStatus(): {
  configured: boolean;
  provider: string;
} {
  const hasExternal = Boolean((process.env.EMBEDDING_API_KEY || process.env.OPENAI_API_KEY || '').trim());
  return {
    configured: hasExternal,
    provider: hasExternal
      ? (process.env.EMBEDDING_MODEL || 'text-embedding-3-small').trim()
      : 'local-dense-hash-96d',
  };
}

/**
 * Classifies a support message into a standardized topic category.
 */
export function classifyConversationCategory(
  text: string
): 'Billing' | 'Technical' | 'Product' | 'Account' | 'Orders' | 'Compliance' | 'General' {
  const lower = text.toLowerCase();
  if (/\b(invoice|billing|payment|charge|refund|po[- ]?\d+|renewal|subscription|seat|pricing|credit card|net[- ]?30)\b/.test(lower)) {
    return 'Billing';
  }
  if (/\b(error|bug|api|webhook|sso|saml|okta|outage|crash|integration|token|timeout|500|403|latency|technical)\b/.test(lower)) {
    return 'Technical';
  }
  if (/\b(order|shipment|shipping|tracking|delivery|scanner|warehouse|package|dispatch)\b/.test(lower)) {
    return 'Orders';
  }
  if (/\b(gdpr|soc ?2|hipaa|compliance|privacy|audit|retention|encryption|security|terms)\b/.test(lower)) {
    return 'Compliance';
  }
  if (/\b(password|login|sign ?in|access|permission|role|account|profile|locked|deactivate|mfa|2fa)\b/.test(lower)) {
    return 'Account';
  }
  if (/\b(feature|roadmap|plan|upgrade|tier|product|demo|capability|supported|how does)\b/.test(lower)) {
    return 'Product';
  }
  return 'General';
}
