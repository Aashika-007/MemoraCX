import 'dotenv/config';
import express, { type Request, type Response } from 'express';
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));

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

async function authenticate(req: Request, res: Response) {
  try {
    return await verifyFirebaseBearerToken(req.headers.authorization);
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Unauthorized request.',
    });
    return null;
  }
}

/**
 * Returns non-sensitive integration availability flags for authenticated users.
 */
app.get('/api/ai/status', async (req: Request, res: Response) => {
  const user = await authenticate(req, res);
  if (!user) return;

  const groq = getGroqStatus();
  const hindsight = getHindsightStatus();
  res.json({
    groqConfigured: groq.configured,
    allowedModels: groq.allowedModels,
    hindsightConfigured: hindsight.configured,
    hindsightHasApiKey: hindsight.hasApiKey,
    hindsightHasBaseUrl: hindsight.hasBaseUrl,
    isAdmin: user.isAdmin,
  });
});

/**
 * Full memory-aware AI customer support pipeline:
 * 1) Verifies Firebase ID token & enforces strict per-customer bank isolation.
 * 2) Recalls relevant historical memories via Hindsight (or isolated Firestore bank).
 * 3) Sends grounded context + recent conversation turns to Groq (or local preview).
 * 4) Runs selective long-term memory extraction and optionally retains to Hindsight.
 */
app.post('/api/ai/respond', async (req: Request, res: Response) => {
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
      error: 'Access denied: cannot retrieve or generate using another customer memory bank.',
    });
    return;
  }

  const effectiveCustomerId = user.isAdmin ? requestedCustomerId : user.uid;
  const bankId = buildIsolatedBankId(effectiveCustomerId);
  const customerName =
    typeof body.customerName === 'string' && body.customerName.trim()
      ? body.customerName.trim().slice(0, 100)
      : 'Customer';

  const cfg = (body.config || {}) as Record<string, unknown>;
  const model = sanitizeGroqModel(cfg.groqModel);
  const temperature = clampNumber(cfg.temperature, 0, 2, 0.35);
  const maxTokens = Math.round(clampNumber(cfg.maxTokens, 128, 8192, 1024));
  const recallTopK = Math.round(clampNumber(cfg.recallTopK, 1, 20, 5));
  const recallThreshold = clampNumber(cfg.recallThreshold, 0, 1, 0.45);
  const memoryEnabled = cfg.memoryEnabled !== false;
  const systemPrompt =
    typeof cfg.systemPrompt === 'string' && cfg.systemPrompt.trim()
      ? cfg.systemPrompt.trim().slice(0, 3000)
      : 'You are MemoraCX, an accurate customer support assistant. Ground answers in recalled customer memories when available and stay concise.';

  const history = sanitizeHistory(body.history);
  const isolatedMemories = sanitizeMemories(body.memories, effectiveCustomerId);
  const knowledgeContext = sanitizeKnowledge(body.knowledgeContext);
  const autoRetain = body.autoRetain !== false;

  // Step 1: Retrieve relevant memories strictly inside this customer's bank
  const recall = await recallFromHindsight(
    effectiveCustomerId,
    bankId,
    rawMessage,
    isolatedMemories,
    recallTopK,
    recallThreshold,
    memoryEnabled
  );

  // Step 2: Generate grounded reply via Groq (or transparent local grounded fallback)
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

  // Step 3: Selective extraction of meaningful long-term facts (skip transient chatter)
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

  const warnings = [recall.warning, generation.warning, retainWarning].filter(
    (w): w is string => Boolean(w)
  );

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
    warnings,
  });
});

/**
 * Explicit retain endpoint to mirror an admin- or customer-approved memory
 * into the customer's isolated Hindsight bank when credentials are configured.
 */
app.post('/api/ai/retain', async (req: Request, res: Response) => {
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
  res.json({
    bankId,
    ...result,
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

startServer().catch((err) => {
  console.error('Failed to start MemoraCX server:', err);
  process.exit(1);
});
