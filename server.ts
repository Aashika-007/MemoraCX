import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildIsolatedBankId,
  sanitizeIdentifier,
  verifyFirebaseBearerToken,
} from './server/authVerify.js';
import {
  extractDurableMemories,
  generateSupportReply,
  getGroqStatus,
  sanitizeGroqModel,
  type ConversationTurnInput,
  type KnowledgeContextInput,
} from './server/groqClient.js';
import {
  getHindsightStatus,
  recallFromHindsight,
  retainToHindsight,
  type MemoryRecordInput,
} from './server/hindsightClient.js';
import {
  chunkDocumentServer,
  classifyConversationCategory,
  generateEmbedding,
  getEmbeddingStatus,
  searchKnowledgeVectors,
  type KbChunkInput,
} from './server/kbVectorEngine.js';
import {
  apiCorsMiddleware,
  createRateLimiter,
  sanitizeErrorMessage,
  securityHeadersMiddleware,
} from './server/securityMiddleware.js';
import {
  deleteTrustedDocChunks,
  getTrustedKbStats,
  searchTrustedKnowledge,
  setTrustedDocChunks,
} from './server/trustedKbStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);

const CUSTOMER_LOCKED_SYSTEM_PROMPT =
  'You are MemoraCX, an accurate customer support assistant. Prioritize verified company documentation and the signed-in customer’s own saved context. Never invent unsupported policies, pricing, or guarantees, and recommend contacting a human specialist when information is insufficient.';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(securityHeadersMiddleware);
app.use('/api', apiCorsMiddleware);
app.use(
  '/api',
  createRateLimiter({ label: 'api-general', windowMs: 60_000, maxRequests: 120 })
);
app.use(express.json({ limit: '1mb' }));

const aiRateLimiter = createRateLimiter({
  label: 'ai-respond',
  windowMs: 60_000,
  maxRequests: 30,
});
const kbAdminRateLimiter = createRateLimiter({
  label: 'kb-admin',
  windowMs: 60_000,
  maxRequests: 20,
});

function clampNumber(raw: unknown, min: number, max: number, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeMemories(raw: unknown, enforcedCustomerId: string): MemoryRecordInput[] {
  if (!Array.isArray(raw)) return [];
  const validCategories = new Set(['Preference', 'Order', 'Issue', 'Interaction']);
  return raw
    .slice(0, 100)
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .filter((item) => String(item.customerId || '') === enforcedCustomerId)
    .map((item) => ({
      id: sanitizeIdentifier(String(item.id || `mem-${Date.now()}`)),
      customerId: enforcedCustomerId,
      bankId: buildIsolatedBankId(enforcedCustomerId),
      category: validCategories.has(String(item.category))
        ? (String(item.category) as MemoryRecordInput['category'])
        : 'Interaction',
      title: String(item.title || 'Memory').slice(0, 120),
      text: String(item.text || '').slice(0, 2000),
      source: String(item.source || 'Firestore').slice(0, 120),
      pinned: Boolean(item.pinned),
      recallCount: Math.max(0, Math.round(Number(item.recallCount || 0))),
      updatedAt: String(item.updatedAt || '').slice(0, 64),
    }));
}

function sanitizeHistory(raw: unknown): ConversationTurnInput[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(-12)
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item): ConversationTurnInput => ({
      role: item.role === 'assistant' ? 'assistant' : 'user',
      content: String(item.content || '').slice(0, 1500),
    }))
    .filter((item) => item.content.trim().length > 0);
}

function sanitizeKnowledge(raw: unknown): KnowledgeContextInput[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 5)
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      title: String(item.title || 'Document').slice(0, 140),
      category: String(item.category || 'Policies').slice(0, 60),
      text: String(item.text || '').slice(0, 1200),
      score: clampNumber(item.score, 0, 1, 0.5),
    }));
}

function sanitizeChunks(rawChunks: unknown): KbChunkInput[] {
  if (!Array.isArray(rawChunks)) return [];
  return rawChunks
    .slice(0, 300)
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      id: sanitizeIdentifier(String(item.id || `chunk-${idx}`)),
      docId: sanitizeIdentifier(String(item.docId || 'doc')),
      docTitle: String(item.docTitle || 'Document').slice(0, 140),
      category: String(item.category || 'Policies').slice(0, 60),
      index: Math.max(1, Math.round(Number(item.index || idx + 1))),
      heading: String(item.heading || 'Section').slice(0, 120),
      text: String(item.text || '').slice(0, 2000),
      tokenCount: Math.max(0, Math.round(Number(item.tokenCount || 0))),
      embedding: Array.isArray(item.embedding)
        ? item.embedding
            .slice(0, 256)
            .map((n) => Number(n))
            .filter((n) => Number.isFinite(n))
        : undefined,
    }))
    .filter((c) => c.text.trim().length > 0);
}

async function authenticate(req: Request, res: Response) {
  try {
    return await verifyFirebaseBearerToken(req.headers.authorization);
  } catch {
    res.status(401).json({ error: 'Authentication required.' });
    return null;
  }
}

/**
 * Integration status endpoint.
 * Non-admin callers receive only a minimal readiness indicator; detailed
 * server configuration flags are restricted to verified administrators.
 */
app.get('/api/ai/status', async (req: Request, res: Response) => {
  const user = await authenticate(req, res);
  if (!user) return;

  if (!user.isAdmin) {
    res.json({ isAdmin: false, ready: true });
    return;
  }

  const groq = getGroqStatus();
  const hindsight = getHindsightStatus();
  const embedding = getEmbeddingStatus();
  const trustedKb = getTrustedKbStats();
  res.json({
    groqConfigured: groq.configured,
    allowedModels: groq.allowedModels,
    hindsightConfigured: hindsight.configured,
    hindsightHasApiKey: hindsight.hasApiKey,
    hindsightHasBaseUrl: hindsight.hasBaseUrl,
    embeddingConfigured: embedding.configured,
    embeddingProvider: embedding.provider,
    trustedKbDocs: trustedKb.docCount,
    trustedKbChunks: trustedKb.chunkCount,
    isAdmin: true,
  });
});

/**
 * Memory-aware AI customer support pipeline:
 * 1) Verifies Firebase ID token & enforces strict per-customer bank isolation.
 * 2) Locks model/prompt/token settings for non-admin customers.
 * 3) Retrieves company KB exclusively from trusted server-side storage for customers.
 * 4) Redacts internal prompts, diagnostics, and raw warnings from customer responses.
 */
app.post('/api/ai/respond', aiRateLimiter, async (req: Request, res: Response) => {
  const startedAt = Date.now();
  const user = await authenticate(req, res);
  if (!user) return;

  const body = (req.body || {}) as Record<string, unknown>;
  const rawMessage = typeof body.message === 'string' ? body.message.trim() : '';
  if (!rawMessage || rawMessage.length > 4000) {
    res.status(400).json({ error: 'Message must be a non-empty string up to 4,000 characters.' });
    return;
  }

  // Strict customer memory isolation boundary
  const requestedCustomerId =
    typeof body.customerId === 'string' && body.customerId.trim()
      ? sanitizeIdentifier(body.customerId)
      : user.uid;

  if (!user.isAdmin && requestedCustomerId !== user.uid) {
    res.status(403).json({
      error: 'Access denied: cannot access another customer memory bank.',
    });
    return;
  }

  const effectiveCustomerId = user.isAdmin ? requestedCustomerId : user.uid;
  const bankId = buildIsolatedBankId(effectiveCustomerId);
  const customerName =
    typeof body.customerName === 'string' && body.customerName.trim()
      ? body.customerName.trim().slice(0, 100)
      : 'Customer';

  // Server-locked settings for customers; customizable only by verified admins
  const cfg = user.isAdmin ? ((body.config || {}) as Record<string, unknown>) : {};
  const model = user.isAdmin ? sanitizeGroqModel(cfg.groqModel) : 'llama-3.3-70b-versatile';
  const temperature = user.isAdmin ? clampNumber(cfg.temperature, 0, 2, 0.35) : 0.35;
  const maxTokens = user.isAdmin ? Math.round(clampNumber(cfg.maxTokens, 128, 8192, 1024)) : 1024;
  const recallTopK = user.isAdmin ? Math.round(clampNumber(cfg.recallTopK, 1, 20, 5)) : 5;
  const recallThreshold = user.isAdmin ? clampNumber(cfg.recallThreshold, 0, 1, 0.45) : 0.45;
  const memoryEnabled = user.isAdmin ? cfg.memoryEnabled !== false : true;
  const systemPrompt =
    user.isAdmin && typeof cfg.systemPrompt === 'string' && cfg.systemPrompt.trim()
      ? cfg.systemPrompt.trim().slice(0, 3000)
      : CUSTOMER_LOCKED_SYSTEM_PROMPT;

  const history = sanitizeHistory(body.history);
  const isolatedMemories = sanitizeMemories(body.memories, effectiveCustomerId);
  const autoRetain = body.autoRetain !== false;

  // Step 1: Retrieve verified company KB strictly from trusted backend store for non-admins
  let knowledgeContext: KnowledgeContextInput[] = [];
  const trustedSearch = await searchTrustedKnowledge(rawMessage, 4, 0.2);
  if (trustedSearch.matches.length > 0) {
    knowledgeContext = trustedSearch.matches.map((m) => ({
      title: m.docTitle,
      category: m.category,
      text: m.text,
      score: m.score,
    }));
  } else if (user.isAdmin) {
    // Verified admin Playground/Console fallback when trusted store hasn't synced yet
    knowledgeContext = sanitizeKnowledge(body.knowledgeContext);
  }

  // Step 2: Retrieve relevant memories strictly inside this customer's bank
  const recall = await recallFromHindsight(
    effectiveCustomerId,
    bankId,
    rawMessage,
    isolatedMemories,
    recallTopK,
    recallThreshold,
    memoryEnabled
  );

  // Step 3: Generate grounded reply via Groq (or transparent local grounded fallback)
  const generation = await generateSupportReply({
    model,
    temperature,
    maxTokens,
    systemPrompt,
    bankId,
    customerName,
    userMessage: rawMessage,
    history,
    usedMemories: recall.used,
    knowledgeContext,
    memoryEnabled,
  });

  // Step 4: Selective extraction of meaningful long-term facts (skip transient chatter)
  const extraction = memoryEnabled
    ? await extractDurableMemories({
        userMessage: rawMessage,
        assistantReply: generation.reply,
        existingTitles: isolatedMemories.map((m) => m.title),
      })
    : {
        shouldRetain: false,
        reason: 'Long-term memory is disabled in AI settings.',
        memories: [],
        extractor: 'heuristic-selective' as const,
      };

  let hindsightRetainStatus: 'retained' | 'skipped' | 'not-configured' | 'failed' = 'skipped';
  let retainWarning: string | undefined;

  if (autoRetain && extraction.shouldRetain && extraction.memories.length > 0) {
    const retainRes = await retainToHindsight(
      bankId,
      extraction.memories.map((m) => ({
        category: m.category,
        title: m.title,
        text: m.text,
        source: 'AI extracted · Support chat',
      }))
    );
    if (retainRes.retained) {
      hindsightRetainStatus = 'retained';
    } else if (retainRes.provider === 'not-configured') {
      hindsightRetainStatus = 'not-configured';
    } else {
      hindsightRetainStatus = 'failed';
      retainWarning = retainRes.error;
    }
  }

  const autoCategory = classifyConversationCategory(rawMessage);
  const maxKbScore = knowledgeContext.reduce((m, k) => Math.max(m, k.score), 0);
  const insufficientKnowledge =
    recall.used.length === 0 && (knowledgeContext.length === 0 || maxKbScore < 0.35);

  // Strictly redact internal prompts, below-threshold memories, diagnostics, and raw warnings for customers
  if (!user.isAdmin) {
    res.json({
      reply: generation.reply,
      usedMemories: recall.used.map((u) => ({
        memory: {
          id: u.memory.id,
          category: u.memory.category,
          title: u.memory.title,
        },
        score: u.score,
      })),
      extraction: {
        shouldRetain: extraction.shouldRetain,
        memories: extraction.memories.map((m) => ({
          category: m.category,
          title: m.title,
          text: m.text,
          confidence: m.confidence,
        })),
      },
      autoCategory,
      insufficientKnowledge,
      warnings: [],
    });
    return;
  }

  const warnings = [recall.warning, generation.warning, retainWarning].filter(
    (w): w is string => Boolean(w)
  );
  const embedding = getEmbeddingStatus();

  res.json({
    reply: generation.reply,
    provider: generation.provider,
    model,
    bankId,
    recallSource: recall.source,
    matches: recall.matches,
    usedMemories: recall.used,
    assembledPrompt: generation.assembledPrompt,
    estimatedTokens: generation.estimatedTokens,
    latencyMs: Date.now() - startedAt,
    extraction,
    hindsightRetainStatus,
    autoCategory,
    insufficientKnowledge,
    embeddingProvider: embedding.provider,
    warnings,
  });
});

/**
 * Explicit retain endpoint scoped strictly to the authenticated customer's bank
 * (or admin-selected customer bank).
 */
app.post('/api/ai/retain', aiRateLimiter, async (req: Request, res: Response) => {
  const user = await authenticate(req, res);
  if (!user) return;

  const body = (req.body || {}) as Record<string, unknown>;
  const requestedCustomerId =
    typeof body.customerId === 'string' && body.customerId.trim()
      ? sanitizeIdentifier(body.customerId)
      : user.uid;

  if (!user.isAdmin && requestedCustomerId !== user.uid) {
    res.status(403).json({
      error: 'Access denied: cannot write to another customer memory bank.',
    });
    return;
  }

  const effectiveCustomerId = user.isAdmin ? requestedCustomerId : user.uid;
  const bankId = buildIsolatedBankId(effectiveCustomerId);
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, 2000) : '';
  const source =
    typeof body.source === 'string' && body.source.trim()
      ? body.source.trim().slice(0, 120)
      : 'Support desk';
  const rawCat = String(body.category || 'Interaction');
  const category: MemoryRecordInput['category'] =
    rawCat === 'Preference' ||
    rawCat === 'Order' ||
    rawCat === 'Issue' ||
    rawCat === 'Interaction'
      ? rawCat
      : 'Interaction';

  if (!title || !text) {
    res.status(400).json({ error: 'Memory title and text are required.' });
    return;
  }

  const result = await retainToHindsight(bankId, [{ category, title, text, source }]);
  if (!user.isAdmin) {
    res.json({ retained: result.retained });
    return;
  }
  res.json({
    bankId,
    ...result,
  });
});

/**
 * Admin-only knowledge base indexing endpoint:
 * splits extracted document text into overlapping semantic chunks, computes
 * dense vector embeddings, and registers them in the trusted server-side store.
 */
app.post('/api/kb/index', kbAdminRateLimiter, async (req: Request, res: Response) => {
  const startedAt = Date.now();
  const user = await authenticate(req, res);
  if (!user) return;
  if (!user.isAdmin) {
    res.status(403).json({ error: 'Administrator privileges required to index documents.' });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const docId = sanitizeIdentifier(String(body.docId || `kb-${Date.now().toString(36)}`));
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 140) : '';
  const category = typeof body.category === 'string' ? body.category.trim().slice(0, 60) : 'Policies';
  const rawText = typeof body.text === 'string' ? body.text.trim().slice(0, 120000) : '';

  if (!title) {
    res.status(400).json({ error: 'Document title is required.' });
    return;
  }

  const baseChunks = chunkDocumentServer(docId, title, category, rawText);
  let embeddingProvider = getEmbeddingStatus().provider;

  const chunksWithVectors = await Promise.all(
    baseChunks.map(async (chunk) => {
      const emb = await generateEmbedding(`${chunk.heading}\n${chunk.text}`);
      embeddingProvider = emb.provider;
      return {
        id: chunk.id,
        index: chunk.index,
        heading: chunk.heading,
        text: chunk.text,
        tokenCount: chunk.tokenCount,
        embedding: emb.vector,
      };
    })
  );

  // Register verified document chunks inside the trusted backend KB registry
  setTrustedDocChunks(
    docId,
    chunksWithVectors.map((c) => ({
      ...c,
      docId,
      docTitle: title,
      category,
    }))
  );

  const totalTokens = chunksWithVectors.reduce((sum, c) => sum + c.tokenCount, 0);
  res.json({
    docId,
    chunkCount: chunksWithVectors.length,
    tokenCount: totalTokens,
    embeddingProvider,
    chunks: chunksWithVectors,
    latencyMs: Date.now() - startedAt,
  });
});

/**
 * Admin-only sync endpoint to hydrate the trusted server-side KB registry
 * from persisted Firestore knowledge base documents after server restart.
 */
app.post('/api/kb/sync', kbAdminRateLimiter, async (req: Request, res: Response) => {
  const user = await authenticate(req, res);
  if (!user) return;
  if (!user.isAdmin) {
    res.status(403).json({ error: 'Administrator privileges required.' });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const docs = Array.isArray(body.docs) ? body.docs.slice(0, 100) : [];
  let syncedDocs = 0;

  for (const item of docs) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const docId = sanitizeIdentifier(String(rec.id || ''));
    const title = String(rec.title || 'Document').slice(0, 140);
    const category = String(rec.category || 'Policies').slice(0, 60);
    const chunks = sanitizeChunks(
      Array.isArray(rec.chunks)
        ? rec.chunks.map((c) =>
            c && typeof c === 'object'
              ? { ...(c as Record<string, unknown>), docId, docTitle: title, category }
              : c
          )
        : []
    );
    if (docId && chunks.length > 0) {
      setTrustedDocChunks(docId, chunks);
      syncedDocs += 1;
    }
  }

  res.json({ syncedDocs, ...getTrustedKbStats() });
});

app.delete('/api/kb/:docId', kbAdminRateLimiter, async (req: Request, res: Response) => {
  const user = await authenticate(req, res);
  if (!user) return;
  if (!user.isAdmin) {
    res.status(403).json({ error: 'Administrator privileges required.' });
    return;
  }
  const docId = sanitizeIdentifier(String(req.params.docId || ''));
  const removed = deleteTrustedDocChunks(docId);
  res.json({ removed, docId });
});

/**
 * Hybrid vector cosine + lexical search.
 * Non-admin callers query only the trusted backend store; admins may search
 * against unsynced preview chunks during management workflows.
 */
app.post('/api/kb/search', aiRateLimiter, async (req: Request, res: Response) => {
  const startedAt = Date.now();
  const user = await authenticate(req, res);
  if (!user) return;

  const body = (req.body || {}) as Record<string, unknown>;
  const query = typeof body.query === 'string' ? body.query.trim().slice(0, 600) : '';
  const topK = Math.round(clampNumber(body.topK, 1, 10, 4));
  if (!query) {
    res.json({ matches: [], embeddingProvider: getEmbeddingStatus().provider, latencyMs: 0 });
    return;
  }

  const trustedRes = await searchTrustedKnowledge(query, topK, 0.18);
  if (!user.isAdmin || trustedRes.matches.length > 0 || !Array.isArray(body.chunks)) {
    res.json({
      matches: trustedRes.matches,
      ...(user.isAdmin
        ? { embeddingProvider: trustedRes.embeddingProvider, latencyMs: Date.now() - startedAt }
        : {}),
    });
    return;
  }

  const sanitizedAdminChunks = sanitizeChunks(body.chunks);
  const searchRes = await searchKnowledgeVectors(query, sanitizedAdminChunks, topK, 0.18);
  res.json({
    ...searchRes,
    latencyMs: Date.now() - startedAt,
  });
});

// Safe API error handler — prevents stack traces or raw upstream payloads leaking
app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const isSyntaxErr =
    err instanceof SyntaxError && 'status' in err && Number((err as { status?: number }).status) === 400;
  if (isSyntaxErr) {
    res.status(400).json({ error: 'Invalid JSON request body.' });
    return;
  }
  res.status(500).json({
    error: sanitizeErrorMessage(err, 'An unexpected server error occurred.'),
  });
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MemoraCX server listening on http://localhost:${PORT}`);
  });
}

startServer().catch(() => {
  console.error('Failed to start MemoraCX server.');
  process.exit(1);
});
