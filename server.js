// server.ts
import "dotenv/config";
import express from "express";
import fs2 from "node:fs";
import path2 from "node:path";
import { fileURLToPath } from "node:url";

// server/authVerify.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
var BOOTSTRAPPED_ADMIN_EMAIL = "b.aashikareddy123@gmail.com";
var CERTS_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
var cachedProjectId = null;
var cachedCerts = {};
var certsExpiresAt = 0;
function getProjectId() {
  if (cachedProjectId) return cachedProjectId;
  if (process.env.FIREBASE_PROJECT_ID) {
    cachedProjectId = process.env.FIREBASE_PROJECT_ID.trim();
    return cachedProjectId;
  }
  const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
  const raw = fs.readFileSync(configPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed.projectId || typeof parsed.projectId !== "string") {
    throw new Error("Firebase projectId is not configured.");
  }
  cachedProjectId = parsed.projectId.trim();
  return cachedProjectId;
}
async function getGoogleCerts(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && now < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6e3);
  const res = await fetch(CERTS_URL, { signal: controller.signal }).finally(
    () => clearTimeout(timer)
  );
  if (!res.ok) {
    throw new Error("Unable to fetch Firebase public signing certificates.");
  }
  const cacheControl = res.headers.get("cache-control") || "";
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.min(3600, Number(maxAgeMatch[1])) : 300;
  cachedCerts = await res.json();
  certsExpiresAt = now + Math.max(60, maxAgeSec) * 1e3;
  return cachedCerts;
}
function base64UrlDecode(input) {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4;
  const padded = padding === 0 ? normalized : normalized + "=".repeat(4 - padding);
  return Buffer.from(padded, "base64");
}
function sanitizeIdentifier(raw) {
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 128);
}
function buildIsolatedBankId(customerId) {
  const safe = sanitizeIdentifier(customerId).toLowerCase() || "unknown";
  return `memoracx-customer-${safe}`.slice(0, 160);
}
async function verifyFirebaseBearerToken(authHeader) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new Error("Missing Authorization Bearer token.");
  }
  const token = authHeader.slice(7).trim();
  if (token.length === 0 || token.length > 4096) {
    throw new Error("Invalid Firebase ID token length.");
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed Firebase ID token.");
  }
  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString("utf8"));
    payload = JSON.parse(base64UrlDecode(payloadB64).toString("utf8"));
  } catch {
    throw new Error("Malformed Firebase ID token encoding.");
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    throw new Error("Unsupported token signature algorithm.");
  }
  let certs = await getGoogleCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    certs = await getGoogleCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error("Unknown Firebase signing key.");
  }
  const verifier = crypto.createVerify("RSA-SHA256");
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const valid = verifier.verify(certPem, base64UrlDecode(sigB64));
  if (!valid) {
    throw new Error("Invalid Firebase ID token signature.");
  }
  const projectId = getProjectId();
  const nowSec = Math.floor(Date.now() / 1e3);
  if (payload.aud !== projectId) {
    throw new Error("Token audience mismatch.");
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error("Token issuer mismatch.");
  }
  if (!payload.sub || typeof payload.sub !== "string" || payload.sub.length > 128) {
    throw new Error("Token missing valid subject.");
  }
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw new Error("Firebase ID token has expired.");
  }
  if (typeof payload.iat !== "number" || payload.iat > nowSec + 300) {
    throw new Error("Invalid token issued-at timestamp.");
  }
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
  const emailVerified = payload.email_verified === true;
  const isAdmin = emailVerified && email === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
  return {
    uid: sanitizeIdentifier(payload.sub),
    email,
    emailVerified,
    isAdmin
  };
}

// server/groqClient.ts
var ALLOWED_MODELS = /* @__PURE__ */ new Set([
  "llama-3.3-70b-versatile",
  "llama-3.1-8b-instant",
  "mixtral-8x7b-32768"
]);
function getGroqStatus() {
  return {
    configured: Boolean((process.env.GROQ_API_KEY || "").trim()),
    allowedModels: Array.from(ALLOWED_MODELS)
  };
}
function sanitizeGroqModel(raw) {
  if (typeof raw === "string" && ALLOWED_MODELS.has(raw)) {
    return raw;
  }
  return "llama-3.3-70b-versatile";
}
async function callGroqChat(params) {
  const apiKey = (process.env.GROQ_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not configured on the server.");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15e3);
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: params.model,
      temperature: params.temperature,
      max_tokens: params.maxTokens,
      messages: params.messages,
      ...params.jsonMode ? { response_format: { type: "json_object" } } : {}
    }),
    signal: controller.signal
  }).finally(() => clearTimeout(timer));
  if (!res.ok) {
    throw new Error(`Groq API returned HTTP ${res.status}.`);
  }
  const data = await res.json();
  const content = data.choices?.[0]?.message?.content?.trim() || "";
  const totalTokens = Number(data.usage?.total_tokens || 0);
  return { content, totalTokens };
}
async function generateSupportReply(input) {
  const memoryBlock = !input.memoryEnabled ? "(Long-term customer memory recall is disabled in current AI settings.)" : input.usedMemories.length > 0 ? input.usedMemories.map(
    (m, i) => `[M${i + 1}] (${m.memory.category}, score ${m.score.toFixed(2)}) ${m.memory.title}: ${m.memory.text}`
  ).join("\n") : `(No memories in bank ${input.bankId} met the recall threshold.)`;
  const kbBlock = input.knowledgeContext.length > 0 ? input.knowledgeContext.map(
    (k, i) => `[KB${i + 1}] (${k.category}, score ${k.score.toFixed(2)}) ${k.title}: ${k.text}`
  ).join("\n") : "(No company knowledge base chunks matched this query.)";
  const systemContent = `${input.systemPrompt.trim()}

CUSTOMER MEMORY BANK: ${input.bankId} (Account: ${input.customerName})
GROUNDING & SAFETY RULES:
1. Prioritize verified COMPANY KNOWLEDGE BASE CONTEXT below over general assumptions.
2. Only reference facts from this customer's isolated memory bank and the company knowledge base. Never mention or speculate about any other customer.
3. Never invent unsupported policies, refund windows, pricing, SLAs, or product guarantees.
4. If the available company knowledge base and customer memories do not contain enough information to answer accurately, clearly say so and suggest escalating to a human specialist.

RECALLED CUSTOMER MEMORIES:
${memoryBlock}

COMPANY KNOWLEDGE BASE CONTEXT:
${kbBlock}`;
  const assembledPrompt = `MODEL: ${input.model} | TEMP: ${input.temperature.toFixed(2)} | MAX_TOKENS: ${input.maxTokens}
BANK: ${input.bankId}

SYSTEM:
${systemContent}

CUSTOMER QUERY:
${input.userMessage}`;
  const recentTurns = input.history.slice(-10).map((t) => ({
    role: t.role,
    content: t.content.slice(0, 1500)
  }));
  if (getGroqStatus().configured) {
    try {
      const result = await callGroqChat({
        model: input.model,
        temperature: input.temperature,
        maxTokens: input.maxTokens,
        messages: [
          { role: "system", content: systemContent },
          ...recentTurns,
          { role: "user", content: input.userMessage }
        ]
      });
      return {
        reply: result.content,
        provider: "groq-live",
        estimatedTokens: result.totalTokens || Math.max(48, Math.round((assembledPrompt.length + result.content.length) / 4)),
        assembledPrompt
      };
    } catch (err) {
      const fallback = buildLocalGroundedReply(input);
      return {
        reply: fallback,
        provider: "local-grounded-preview",
        estimatedTokens: Math.max(
          48,
          Math.round((assembledPrompt.length + fallback.length) / 4)
        ),
        assembledPrompt,
        warning: "Live AI generation temporarily unavailable; showing grounded fallback reply."
      };
    }
  }
  const localReply = buildLocalGroundedReply(input);
  return {
    reply: localReply,
    provider: "local-grounded-preview",
    estimatedTokens: Math.max(
      48,
      Math.round((assembledPrompt.length + localReply.length) / 4)
    ),
    assembledPrompt
  };
}
function buildLocalGroundedReply(input) {
  const parts = [];
  if (!input.memoryEnabled) {
    parts.push(
      "Long-term memory recall is currently turned off, so this reply uses system instructions and company documents only."
    );
  } else if (input.usedMemories.length > 0) {
    parts.push(
      `Based on your account memory (${input.usedMemories[0].memory.title}): ${input.usedMemories.slice(0, 2).map((m) => m.memory.text).join(" ")}`
    );
  }
  if (input.knowledgeContext.length > 0) {
    parts.push(
      `From ${input.knowledgeContext[0].title}: ${input.knowledgeContext[0].text.slice(0, 260)}`
    );
  }
  if (parts.length === 0) {
    return `I checked your isolated memory bank (${input.bankId}) and indexed company documentation, and I do not have enough verified information to answer this accurately without guessing. Please share more detail or escalate this thread to a human specialist.`;
  }
  return parts.join(" ");
}
async function extractDurableMemories(input) {
  const trimmed = input.userMessage.trim();
  if (trimmed.length < 18) {
    return {
      shouldRetain: false,
      reason: "Short or transient message \u2014 kept in temporary conversation context only.",
      memories: [],
      extractor: getGroqStatus().configured ? "groq-live" : "heuristic-selective"
    };
  }
  if (getGroqStatus().configured) {
    try {
      const prompt = `Analyze this customer support exchange and decide whether it contains NEW durable, long-term customer facts worth storing in Hindsight memory.
DO NOT store greetings, thanks, yes/no replies, casual small talk, or temporary one-off questions that reveal no customer preference, order/PO detail, product interest, recurring issue, or unresolved complaint.

Existing memory titles (avoid duplicates): ${input.existingTitles.slice(0, 20).join("; ") || "None"}

Customer message: "${trimmed.slice(0, 1200)}"
Assistant reply: "${input.assistantReply.slice(0, 1200)}"

Respond strictly in JSON with this exact shape:
{
  "shouldRetain": boolean,
  "reason": "brief explanation",
  "memories": [
    {
      "category": "Preference" | "Order" | "Issue" | "Interaction",
      "title": "short 3-6 word title",
      "text": "concise durable fact in third person",
      "confidence": 0.0 to 1.0
    }
  ]
}
Keep at most 2 memories. Only include items with confidence >= 0.7.`;
      const res = await callGroqChat({
        model: "llama-3.1-8b-instant",
        temperature: 0.1,
        maxTokens: 420,
        jsonMode: true,
        messages: [
          {
            role: "system",
            content: "You are a strict memory-triage classifier for a customer support platform. Output valid JSON only."
          },
          { role: "user", content: prompt }
        ]
      });
      const parsed = JSON.parse(res.content);
      const validMemories = (parsed.memories || []).filter((m) => typeof m.title === "string" && typeof m.text === "string" && (m.confidence ?? 0) >= 0.7).slice(0, 2).map((m) => ({
        category: m.category === "Preference" || m.category === "Order" || m.category === "Issue" || m.category === "Interaction" ? m.category : "Interaction",
        title: String(m.title).trim().slice(0, 120),
        text: String(m.text).trim().slice(0, 600),
        confidence: Math.min(1, Math.max(0, Number(m.confidence ?? 0.8)))
      }));
      return {
        shouldRetain: Boolean(parsed.shouldRetain && validMemories.length > 0),
        reason: String(
          parsed.reason || (validMemories.length > 0 ? "Durable customer fact identified for long-term retention." : "Temporary conversation context \u2014 skipped permanent storage.")
        ).slice(0, 240),
        memories: validMemories,
        extractor: "groq-live"
      };
    } catch {
    }
  }
  return runHeuristicExtraction(trimmed, input.existingTitles);
}
function runHeuristicExtraction(message, existingTitles) {
  const lower = message.toLowerCase();
  if (/^(hi|hello|hey|thanks|thank you|ok|okay|sure|got it|cool|bye|yes|no)\b[!. ]*$/i.test(message)) {
    return {
      shouldRetain: false,
      reason: "Greeting or acknowledgement \u2014 kept in temporary conversation context only.",
      memories: [],
      extractor: "heuristic-selective"
    };
  }
  const rules = [
    {
      regex: /\b(prefer|always|only contact|best time|callback|send (?:me )?(?:an? )?email|cc |slack|phone call|morning|afternoon)\b/i,
      category: "Preference",
      title: "Communication preference",
      confidence: 0.86
    },
    {
      regex: /\b(po[- ]?\d+|invoice|renewal|seat|billing|purchase order|order ?#?\w+|shipment|shipping|tracking)\b/i,
      category: "Order",
      title: "Order & billing reference",
      confidence: 0.84
    },
    {
      regex: /\b(unresolved|broken|still failing|outage|error|bug|issue|complaint|escalat|refund|blocked|downtime|recurring)\b/i,
      category: "Issue",
      title: "Reported support issue",
      confidence: 0.85
    },
    {
      regex: /\b(interested in|evaluating|upgrade|migrating|planning to|enterprise plan|annual contract|sso|saml|webhook)\b/i,
      category: "Interaction",
      title: "Product interest signal",
      confidence: 0.8
    }
  ];
  const candidates = [];
  const lowerExisting = existingTitles.map((t) => t.toLowerCase());
  for (const rule of rules) {
    if (rule.regex.test(lower) && candidates.length < 2) {
      const snippet = message.replace(/\s+/g, " ").trim().slice(0, 260);
      const isDuplicate = lowerExisting.some((t) => t.includes(snippet.toLowerCase().slice(0, 28)));
      if (!isDuplicate) {
        candidates.push({
          category: rule.category,
          title: rule.title,
          text: snippet,
          confidence: rule.confidence
        });
      }
    }
  }
  if (candidates.length === 0) {
    return {
      shouldRetain: false,
      reason: "No durable preference, order detail, product interest, or complaint detected \u2014 kept as temporary context.",
      memories: [],
      extractor: "heuristic-selective"
    };
  }
  return {
    shouldRetain: true,
    reason: `Identified ${candidates.length} durable ${candidates[0].category.toLowerCase()} signal${candidates.length > 1 ? "s" : ""} worth retaining in Hindsight.`,
    memories: candidates,
    extractor: "heuristic-selective"
  };
}

// server/hindsightClient.ts
var STOP_WORDS = /* @__PURE__ */ new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "what",
  "when",
  "where",
  "your",
  "about",
  "have",
  "does",
  "did",
  "can",
  "our",
  "are",
  "you",
  "will",
  "please",
  "any",
  "into",
  "over",
  "also",
  "just",
  "hello",
  "hey",
  "thanks"
]);
function isPrivateOrMetadataHost(hostname) {
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower === "127.0.0.1" || lower === "0.0.0.0" || lower === "::1" || lower === "[::1]" || lower === "169.254.169.254" || lower.endsWith(".local") || lower.endsWith(".internal")) {
    return true;
  }
  const ipv4 = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}
function getValidatedHindsightBaseUrl() {
  const raw = (process.env.HINDSIGHT_BASE_URL || "").trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    const allowHttp = process.env.NODE_ENV !== "production";
    if (parsed.protocol !== "https:" && !(allowHttp && parsed.protocol === "http:")) {
      return null;
    }
    if (parsed.username || parsed.password) return null;
    if (isPrivateOrMetadataHost(parsed.hostname)) return null;
    return raw.replace(/\/+$/, "");
  } catch {
    return null;
  }
}
function getHindsightStatus() {
  const hasApiKey = Boolean((process.env.HINDSIGHT_API_KEY || "").trim());
  const hasBaseUrl = Boolean(getValidatedHindsightBaseUrl());
  return {
    configured: hasApiKey && hasBaseUrl,
    hasApiKey,
    hasBaseUrl
  };
}
function extractQueryTerms(query) {
  return Array.from(
    new Set(
      query.toLowerCase().split(/[^a-z0-9#_-]+/).filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
    )
  );
}
function recallIsolatedLocal(customerId, bankId, query, allMemories, topK, threshold, memoryEnabled) {
  const bankMemories = allMemories.filter((m) => m.customerId === customerId);
  const terms = extractQueryTerms(query);
  const scored = bankMemories.map((memory) => {
    const titleHay = memory.title.toLowerCase();
    const bodyHay = `${memory.text} ${memory.category} ${memory.source}`.toLowerCase();
    const matchedTerms = [];
    let raw = 0;
    for (const term of terms) {
      if (titleHay.includes(term)) {
        raw += 0.34;
        matchedTerms.push(term);
      } else if (bodyHay.includes(term)) {
        raw += 0.22;
        matchedTerms.push(term);
      }
    }
    if (memory.pinned && raw > 0) raw += 0.12;
    if (terms.length === 0 && memory.pinned) raw = 0.55;
    const score = Math.min(0.99, Math.round(raw * 100) / 100);
    return {
      memory: { ...memory, bankId },
      score,
      passedThreshold: memoryEnabled && score >= threshold,
      matchedTerms,
      origin: "firestore-isolated"
    };
  }).sort(
    (a, b) => b.score - a.score || Number(b.memory.pinned ?? false) - Number(a.memory.pinned ?? false) || (b.memory.recallCount ?? 0) - (a.memory.recallCount ?? 0)
  );
  const used = memoryEnabled ? scored.filter((item) => item.passedThreshold).slice(0, topK) : [];
  return { matches: scored, used };
}
async function recallFromHindsight(customerId, bankId, query, fallbackMemories, topK, threshold, memoryEnabled) {
  if (!memoryEnabled) {
    return {
      source: "firestore-isolated",
      matches: [],
      used: []
    };
  }
  const baseUrl = getValidatedHindsightBaseUrl();
  const apiKey = (process.env.HINDSIGHT_API_KEY || "").trim();
  if (!baseUrl || !apiKey) {
    const local = recallIsolatedLocal(
      customerId,
      bankId,
      query,
      fallbackMemories,
      topK,
      threshold,
      true
    );
    return { source: "firestore-isolated", ...local };
  }
  try {
    const endpoint = `${baseUrl}/v1/default/banks/${encodeURIComponent(bankId)}/memories/recall`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8e3);
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        query: query.slice(0, 1200),
        max_tokens: 1500,
        limit: topK
      }),
      signal: controller.signal
    }).finally(() => clearTimeout(timer));
    if (!res.ok) {
      throw new Error(`Hindsight recall returned HTTP ${res.status}`);
    }
    const data = await res.json();
    const remoteItems = (data.results || []).filter((r) => typeof (r.text || r.content) === "string").map((r, idx) => {
      const text = String(r.text || r.content || "").slice(0, 2e3);
      const rawScore = typeof r.score === "number" ? r.score : 0.78;
      const score = Math.min(0.99, Math.max(0.01, Math.round(rawScore * 100) / 100));
      const categoryRaw = String(r.metadata?.category || r.type || "Interaction");
      const category = categoryRaw === "Preference" || categoryRaw === "Order" || categoryRaw === "Issue" || categoryRaw === "Interaction" ? categoryRaw : "Interaction";
      return {
        memory: {
          id: String(r.id || `hs-${bankId}-${idx}`),
          customerId,
          bankId,
          category,
          title: String(r.metadata?.title || text.slice(0, 48)).slice(0, 120),
          text,
          source: "Hindsight Bank",
          pinned: false,
          recallCount: 1,
          updatedAt: "Hindsight live"
        },
        score,
        passedThreshold: score >= threshold,
        matchedTerms: [],
        origin: "hindsight-live"
      };
    });
    const local = recallIsolatedLocal(
      customerId,
      bankId,
      query,
      fallbackMemories,
      topK,
      threshold,
      true
    );
    const dedupMap = /* @__PURE__ */ new Map();
    for (const item of [...remoteItems, ...local.matches]) {
      const key = item.memory.text.trim().toLowerCase().slice(0, 100);
      const prev = dedupMap.get(key);
      if (!prev || item.score > prev.score) {
        dedupMap.set(key, item);
      }
    }
    const merged = Array.from(dedupMap.values()).sort((a, b) => b.score - a.score);
    const used = merged.filter((m) => m.passedThreshold).slice(0, topK);
    return {
      source: "hindsight-live",
      matches: merged,
      used
    };
  } catch (err) {
    const local = recallIsolatedLocal(
      customerId,
      bankId,
      query,
      fallbackMemories,
      topK,
      threshold,
      true
    );
    return {
      source: "firestore-isolated",
      ...local,
      warning: "External memory service unavailable; used isolated Firestore bank fallback."
    };
  }
}
async function retainToHindsight(bankId, items) {
  const baseUrl = getValidatedHindsightBaseUrl();
  const apiKey = (process.env.HINDSIGHT_API_KEY || "").trim();
  if (!baseUrl || !apiKey) {
    return { retained: false, provider: "not-configured" };
  }
  try {
    const endpoint = `${baseUrl}/v1/default/banks/${encodeURIComponent(bankId)}/memories`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8e3);
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        items: items.map((item) => ({
          content: `[${item.category}] ${item.title}: ${item.text}`,
          context: item.source,
          metadata: {
            category: item.category,
            title: item.title,
            source: item.source
          }
        }))
      }),
      signal: controller.signal
    }).finally(() => clearTimeout(timer));
    if (!res.ok) {
      return {
        retained: false,
        provider: "hindsight-live",
        error: `Memory sync returned HTTP ${res.status}.`
      };
    }
    return { retained: true, provider: "hindsight-live" };
  } catch {
    return {
      retained: false,
      provider: "hindsight-live",
      error: "Unable to reach external memory service."
    };
  }
}

// server/kbVectorEngine.ts
import crypto2 from "node:crypto";
var EMBED_DIMS = 96;
var STOP_WORDS2 = /* @__PURE__ */ new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "what",
  "when",
  "where",
  "your",
  "about",
  "have",
  "does",
  "did",
  "can",
  "our",
  "are",
  "you",
  "will",
  "please",
  "any",
  "into",
  "over",
  "also",
  "just",
  "how",
  "who",
  "was",
  "were",
  "its",
  "they",
  "them",
  "then",
  "than",
  "has",
  "had",
  "been",
  "not",
  "but"
]);
function normalizeVector(vec) {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (norm === 0) return vec;
  return vec.map((v) => Math.round(v / norm * 1e4) / 1e4);
}
function buildHashedDenseEmbedding(text) {
  const vec = new Array(EMBED_DIMS).fill(0);
  const tokens = text.toLowerCase().split(/[^a-z0-9#_-]+/).filter((w) => w.length >= 2 && !STOP_WORDS2.has(w));
  for (const token of tokens) {
    const wHash = crypto2.createHash("sha256").update(`w:${token}`).digest();
    const wIdx = wHash.readUInt16BE(0) % EMBED_DIMS;
    const wSign = (wHash[2] & 1) === 0 ? 1 : -1;
    vec[wIdx] += wSign * 1.4;
    if (token.length >= 4) {
      for (let i = 0; i <= token.length - 3 && i < 12; i++) {
        const tri = token.slice(i, i + 3);
        const tHash = crypto2.createHash("sha256").update(`t:${tri}`).digest();
        const tIdx = tHash.readUInt16BE(0) % EMBED_DIMS;
        const tSign = (tHash[2] & 1) === 0 ? 1 : -1;
        vec[tIdx] += tSign * 0.45;
      }
    }
  }
  return normalizeVector(vec);
}
async function generateEmbedding(text) {
  const apiKey = (process.env.EMBEDDING_API_KEY || process.env.OPENAI_API_KEY || "").trim();
  const safeText = text.slice(0, 3500).trim();
  if (!safeText) {
    return { vector: new Array(EMBED_DIMS).fill(0), provider: "local-dense-hash" };
  }
  if (apiKey) {
    try {
      const model = (process.env.EMBEDDING_MODEL || "text-embedding-3-small").trim();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8e3);
      const res = await fetch("https://api.openai.com/v1/embeddings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({ model, input: safeText }),
        signal: controller.signal
      }).finally(() => clearTimeout(timer));
      if (res.ok) {
        const data = await res.json();
        const rawVec = data.data?.[0]?.embedding;
        if (Array.isArray(rawVec) && rawVec.length > 0) {
          return { vector: rawVec.slice(0, 256).map((n) => Math.round(n * 1e4) / 1e4), provider: "openai-embedding" };
        }
      }
    } catch {
    }
  }
  return { vector: buildHashedDenseEmbedding(safeText), provider: "local-dense-hash" };
}
function cosineSimilarity(a, b) {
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
function chunkDocumentServer(docId, docTitle, category, rawText, maxChars = 480, overlapChars = 80) {
  const normalized = rawText.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const blocks = normalized.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const chunks = [];
  let buffer = "";
  let heading = `${docTitle} \xB7 Section 1`;
  const pushChunk = (text, label) => {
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
      text: clean.slice(0, 2e3),
      tokenCount: Math.max(12, Math.round(clean.length / 4))
    });
  };
  for (const block of blocks) {
    const isHeading = block.startsWith("#") || block.length < 72 && !block.endsWith(".") && blocks.length > 1;
    if (isHeading) {
      if (buffer) {
        pushChunk(buffer, heading);
        buffer = "";
      }
      heading = block.replace(/^#+\s*/, "").slice(0, 80);
      continue;
    }
    if ((buffer + "\n\n" + block).length > maxChars && buffer) {
      pushChunk(buffer, heading);
      const tail = buffer.length > overlapChars ? buffer.slice(-overlapChars).trim() : "";
      buffer = tail ? `${tail} ${block}` : block;
      heading = `${docTitle} \xB7 Section ${chunks.length + 2}`;
    } else {
      buffer = buffer ? `${buffer}

${block}` : block;
    }
  }
  if (buffer) pushChunk(buffer, heading);
  return chunks.slice(0, 40);
}
async function searchKnowledgeVectors(query, chunks, topK = 4, minScore = 0.22) {
  const safeQuery = query.trim();
  if (!safeQuery || chunks.length === 0) {
    return { matches: [], embeddingProvider: "local-dense-hash" };
  }
  const { vector: queryVec, provider } = await generateEmbedding(safeQuery);
  const queryTerms = Array.from(
    new Set(
      safeQuery.toLowerCase().split(/[^a-z0-9#_-]+/).filter((w) => w.length >= 2 && !STOP_WORDS2.has(w))
    )
  );
  const scored = [];
  for (const chunk of chunks) {
    const chunkVec = Array.isArray(chunk.embedding) && chunk.embedding.length > 0 ? chunk.embedding : buildHashedDenseEmbedding(`${chunk.heading} ${chunk.text}`);
    const sameDims = chunkVec.length === queryVec.length;
    const vecSim = sameDims ? Math.max(0, cosineSimilarity(queryVec, chunkVec)) : 0;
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
        score: blended,
        embeddingProvider: provider
      });
    }
  }
  return {
    matches: scored.sort((a, b) => b.score - a.score).slice(0, topK),
    embeddingProvider: provider
  };
}
function getEmbeddingStatus() {
  const hasExternal = Boolean((process.env.EMBEDDING_API_KEY || process.env.OPENAI_API_KEY || "").trim());
  return {
    configured: hasExternal,
    provider: hasExternal ? (process.env.EMBEDDING_MODEL || "text-embedding-3-small").trim() : "local-dense-hash-96d"
  };
}
function classifyConversationCategory(text) {
  const lower = text.toLowerCase();
  if (/\b(invoice|billing|payment|charge|refund|po[- ]?\d+|renewal|subscription|seat|pricing|credit card|net[- ]?30)\b/.test(lower)) {
    return "Billing";
  }
  if (/\b(error|bug|api|webhook|sso|saml|okta|outage|crash|integration|token|timeout|500|403|latency|technical)\b/.test(lower)) {
    return "Technical";
  }
  if (/\b(order|shipment|shipping|tracking|delivery|scanner|warehouse|package|dispatch)\b/.test(lower)) {
    return "Orders";
  }
  if (/\b(gdpr|soc ?2|hipaa|compliance|privacy|audit|retention|encryption|security|terms)\b/.test(lower)) {
    return "Compliance";
  }
  if (/\b(password|login|sign ?in|access|permission|role|account|profile|locked|deactivate|mfa|2fa)\b/.test(lower)) {
    return "Account";
  }
  if (/\b(feature|roadmap|plan|upgrade|tier|product|demo|capability|supported|how does)\b/.test(lower)) {
    return "Product";
  }
  return "General";
}

// server/securityMiddleware.ts
function securityHeadersMiddleware(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-DNS-Prefetch-Control", "off");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    if (!req.path.startsWith("/api/")) {
      res.setHeader(
        "Content-Security-Policy",
        [
          "default-src 'self'",
          "script-src 'self' https://apis.google.com https://www.gstatic.com",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com data:",
          "img-src 'self' data: https://*.googleusercontent.com https://firebasestorage.googleapis.com",
          "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://firebasestorage.googleapis.com wss://*.firebaseio.com",
          "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com",
          "object-src 'none'",
          "base-uri 'self'"
        ].join("; ")
      );
    }
  }
  next();
}
function getAllowedOrigins() {
  const configured = (process.env.ALLOWED_ORIGINS || "").split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean);
  return new Set(configured);
}
function apiCorsMiddleware(req, res, next) {
  const origin = req.headers.origin;
  if (!origin) {
    next();
    return;
  }
  const normalizedOrigin = origin.replace(/\/+$/, "");
  const forwardedHost = req.headers["x-forwarded-host"]?.split(",")[0]?.trim();
  const host = (forwardedHost || req.headers.host || "").trim();
  const allowedConfigured = getAllowedOrigins();
  let originHost = "";
  try {
    originHost = new URL(normalizedOrigin).host;
  } catch {
    res.status(403).json({ error: "Invalid request origin." });
    return;
  }
  const isSameHost = Boolean(host && originHost === host);
  const isExplicitlyAllowed = allowedConfigured.has(normalizedOrigin);
  if (!isSameHost && !isExplicitlyAllowed) {
    res.status(403).json({ error: "Cross-origin request denied." });
    return;
  }
  res.setHeader("Access-Control-Allow-Origin", normalizedOrigin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Max-Age", "600");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
}
var buckets = /* @__PURE__ */ new Map();
function createRateLimiter(options) {
  return (req, res, next) => {
    const now = Date.now();
    if (buckets.size > 5e3) {
      for (const [key2, b] of buckets.entries()) {
        if (b.resetAt <= now) buckets.delete(key2);
      }
    }
    const forwardedFor = req.headers["x-forwarded-for"]?.split(",")[0]?.trim();
    const clientIp = forwardedFor || req.socket.remoteAddress || "unknown";
    const key = `${options.label}:${clientIp}`;
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }
    existing.count += 1;
    if (existing.count > options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1e3));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        error: "Too many requests. Please wait briefly before retrying."
      });
      return;
    }
    next();
  };
}
function sanitizeErrorMessage(err, fallback) {
  const raw = err instanceof Error ? err.message : "";
  if (!raw) return fallback;
  if (/gsk_|sk-|AIza|Bearer\s+[a-zA-Z0-9._-]+|https?:\/\//i.test(raw)) {
    return fallback;
  }
  return raw.slice(0, 140);
}

// server/trustedKbStore.ts
var MAX_DOCS = 100;
var MAX_CHUNKS_PER_DOC = 40;
var trustedDocs = /* @__PURE__ */ new Map();
function setTrustedDocChunks(docId, chunks) {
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
      docId: safeDocId
    }))
  );
}
function deleteTrustedDocChunks(docId) {
  return trustedDocs.delete(docId.trim().slice(0, 128));
}
function getAllTrustedChunks() {
  const out = [];
  for (const list of trustedDocs.values()) {
    for (const chunk of list) {
      out.push(chunk);
    }
  }
  return out;
}
function getTrustedKbStats() {
  let chunkCount = 0;
  for (const list of trustedDocs.values()) {
    chunkCount += list.length;
  }
  return { docCount: trustedDocs.size, chunkCount };
}
async function searchTrustedKnowledge(query, topK = 4, minScore = 0.2) {
  const chunks = getAllTrustedChunks();
  if (chunks.length === 0) {
    return { matches: [], embeddingProvider: "local-dense-hash" };
  }
  return searchKnowledgeVectors(query, chunks, topK, minScore);
}

// server.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path2.dirname(__filename);
var PORT = Number(process.env.PORT || 3e3);
var CUSTOMER_LOCKED_SYSTEM_PROMPT = "You are MemoraCX, an accurate customer support assistant. Prioritize verified company documentation and the signed-in customer\u2019s own saved context. Never invent unsupported policies, pricing, or guarantees, and recommend contacting a human specialist when information is insufficient.";
var app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(securityHeadersMiddleware);
app.use("/api", apiCorsMiddleware);
app.use(
  "/api",
  createRateLimiter({ label: "api-general", windowMs: 6e4, maxRequests: 120 })
);
app.use(express.json({ limit: "1mb" }));
var aiRateLimiter = createRateLimiter({
  label: "ai-respond",
  windowMs: 6e4,
  maxRequests: 30
});
var kbAdminRateLimiter = createRateLimiter({
  label: "kb-admin",
  windowMs: 6e4,
  maxRequests: 20
});
function clampNumber(raw, min, max, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
function sanitizeMemories(raw, enforcedCustomerId) {
  if (!Array.isArray(raw)) return [];
  const validCategories = /* @__PURE__ */ new Set(["Preference", "Order", "Issue", "Interaction"]);
  return raw.slice(0, 100).filter((item) => Boolean(item && typeof item === "object")).filter((item) => String(item.customerId || "") === enforcedCustomerId).map((item) => ({
    id: sanitizeIdentifier(String(item.id || `mem-${Date.now()}`)),
    customerId: enforcedCustomerId,
    bankId: buildIsolatedBankId(enforcedCustomerId),
    category: validCategories.has(String(item.category)) ? String(item.category) : "Interaction",
    title: String(item.title || "Memory").slice(0, 120),
    text: String(item.text || "").slice(0, 2e3),
    source: String(item.source || "Firestore").slice(0, 120),
    pinned: Boolean(item.pinned),
    recallCount: Math.max(0, Math.round(Number(item.recallCount || 0))),
    updatedAt: String(item.updatedAt || "").slice(0, 64)
  }));
}
function sanitizeHistory(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-12).filter((item) => Boolean(item && typeof item === "object")).map((item) => ({
    role: item.role === "assistant" ? "assistant" : "user",
    content: String(item.content || "").slice(0, 1500)
  })).filter((item) => item.content.trim().length > 0);
}
function sanitizeKnowledge(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 5).filter((item) => Boolean(item && typeof item === "object")).map((item) => ({
    title: String(item.title || "Document").slice(0, 140),
    category: String(item.category || "Policies").slice(0, 60),
    text: String(item.text || "").slice(0, 1200),
    score: clampNumber(item.score, 0, 1, 0.5)
  }));
}
function sanitizeChunks(rawChunks) {
  if (!Array.isArray(rawChunks)) return [];
  return rawChunks.slice(0, 300).filter((item) => Boolean(item && typeof item === "object")).map((item, idx) => ({
    id: sanitizeIdentifier(String(item.id || `chunk-${idx}`)),
    docId: sanitizeIdentifier(String(item.docId || "doc")),
    docTitle: String(item.docTitle || "Document").slice(0, 140),
    category: String(item.category || "Policies").slice(0, 60),
    index: Math.max(1, Math.round(Number(item.index || idx + 1))),
    heading: String(item.heading || "Section").slice(0, 120),
    text: String(item.text || "").slice(0, 2e3),
    tokenCount: Math.max(0, Math.round(Number(item.tokenCount || 0))),
    embedding: Array.isArray(item.embedding) ? item.embedding.slice(0, 256).map((n) => Number(n)).filter((n) => Number.isFinite(n)) : void 0
  })).filter((c) => c.text.trim().length > 0);
}
async function authenticate(req, res) {
  try {
    return await verifyFirebaseBearerToken(req.headers.authorization);
  } catch {
    res.status(401).json({ error: "Authentication required." });
    return null;
  }
}
app.get("/api/ai/status", async (req, res) => {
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
    isAdmin: true
  });
});
app.post("/api/ai/respond", aiRateLimiter, async (req, res) => {
  const startedAt = Date.now();
  const user = await authenticate(req, res);
  if (!user) return;
  const body = req.body || {};
  const rawMessage = typeof body.message === "string" ? body.message.trim() : "";
  if (!rawMessage || rawMessage.length > 4e3) {
    res.status(400).json({ error: "Message must be a non-empty string up to 4,000 characters." });
    return;
  }
  const requestedCustomerId = typeof body.customerId === "string" && body.customerId.trim() ? sanitizeIdentifier(body.customerId) : user.uid;
  if (!user.isAdmin && requestedCustomerId !== user.uid) {
    res.status(403).json({
      error: "Access denied: cannot access another customer memory bank."
    });
    return;
  }
  const effectiveCustomerId = user.isAdmin ? requestedCustomerId : user.uid;
  const bankId = buildIsolatedBankId(effectiveCustomerId);
  const customerName = typeof body.customerName === "string" && body.customerName.trim() ? body.customerName.trim().slice(0, 100) : "Customer";
  const cfg = user.isAdmin ? body.config || {} : {};
  const model = user.isAdmin ? sanitizeGroqModel(cfg.groqModel) : "llama-3.3-70b-versatile";
  const temperature = user.isAdmin ? clampNumber(cfg.temperature, 0, 2, 0.35) : 0.35;
  const maxTokens = user.isAdmin ? Math.round(clampNumber(cfg.maxTokens, 128, 8192, 1024)) : 1024;
  const recallTopK = user.isAdmin ? Math.round(clampNumber(cfg.recallTopK, 1, 20, 5)) : 5;
  const recallThreshold = user.isAdmin ? clampNumber(cfg.recallThreshold, 0, 1, 0.45) : 0.45;
  const memoryEnabled = user.isAdmin ? cfg.memoryEnabled !== false : true;
  const systemPrompt = user.isAdmin && typeof cfg.systemPrompt === "string" && cfg.systemPrompt.trim() ? cfg.systemPrompt.trim().slice(0, 3e3) : CUSTOMER_LOCKED_SYSTEM_PROMPT;
  const history = sanitizeHistory(body.history);
  const isolatedMemories = sanitizeMemories(body.memories, effectiveCustomerId);
  const autoRetain = body.autoRetain !== false;
  let knowledgeContext = [];
  const trustedSearch = await searchTrustedKnowledge(rawMessage, 4, 0.2);
  if (trustedSearch.matches.length > 0) {
    knowledgeContext = trustedSearch.matches.map((m) => ({
      title: m.docTitle,
      category: m.category,
      text: m.text,
      score: m.score
    }));
  } else if (user.isAdmin) {
    knowledgeContext = sanitizeKnowledge(body.knowledgeContext);
  }
  const recall = await recallFromHindsight(
    effectiveCustomerId,
    bankId,
    rawMessage,
    isolatedMemories,
    recallTopK,
    recallThreshold,
    memoryEnabled
  );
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
    memoryEnabled
  });
  const extraction = memoryEnabled ? await extractDurableMemories({
    userMessage: rawMessage,
    assistantReply: generation.reply,
    existingTitles: isolatedMemories.map((m) => m.title)
  }) : {
    shouldRetain: false,
    reason: "Long-term memory is disabled in AI settings.",
    memories: [],
    extractor: "heuristic-selective"
  };
  let hindsightRetainStatus = "skipped";
  let retainWarning;
  if (autoRetain && extraction.shouldRetain && extraction.memories.length > 0) {
    const retainRes = await retainToHindsight(
      bankId,
      extraction.memories.map((m) => ({
        category: m.category,
        title: m.title,
        text: m.text,
        source: "AI extracted \xB7 Support chat"
      }))
    );
    if (retainRes.retained) {
      hindsightRetainStatus = "retained";
    } else if (retainRes.provider === "not-configured") {
      hindsightRetainStatus = "not-configured";
    } else {
      hindsightRetainStatus = "failed";
      retainWarning = retainRes.error;
    }
  }
  const autoCategory = classifyConversationCategory(rawMessage);
  const maxKbScore = knowledgeContext.reduce((m, k) => Math.max(m, k.score), 0);
  const insufficientKnowledge = recall.used.length === 0 && (knowledgeContext.length === 0 || maxKbScore < 0.35);
  if (!user.isAdmin) {
    res.json({
      reply: generation.reply,
      usedMemories: recall.used.map((u) => ({
        memory: {
          id: u.memory.id,
          category: u.memory.category,
          title: u.memory.title
        },
        score: u.score
      })),
      extraction: {
        shouldRetain: extraction.shouldRetain,
        memories: extraction.memories.map((m) => ({
          category: m.category,
          title: m.title,
          text: m.text,
          confidence: m.confidence
        }))
      },
      autoCategory,
      insufficientKnowledge,
      warnings: []
    });
    return;
  }
  const warnings = [recall.warning, generation.warning, retainWarning].filter(
    (w) => Boolean(w)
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
    warnings
  });
});
app.post("/api/ai/retain", aiRateLimiter, async (req, res) => {
  const user = await authenticate(req, res);
  if (!user) return;
  const body = req.body || {};
  const requestedCustomerId = typeof body.customerId === "string" && body.customerId.trim() ? sanitizeIdentifier(body.customerId) : user.uid;
  if (!user.isAdmin && requestedCustomerId !== user.uid) {
    res.status(403).json({
      error: "Access denied: cannot write to another customer memory bank."
    });
    return;
  }
  const effectiveCustomerId = user.isAdmin ? requestedCustomerId : user.uid;
  const bankId = buildIsolatedBankId(effectiveCustomerId);
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : "";
  const text = typeof body.text === "string" ? body.text.trim().slice(0, 2e3) : "";
  const source = typeof body.source === "string" && body.source.trim() ? body.source.trim().slice(0, 120) : "Support desk";
  const rawCat = String(body.category || "Interaction");
  const category = rawCat === "Preference" || rawCat === "Order" || rawCat === "Issue" || rawCat === "Interaction" ? rawCat : "Interaction";
  if (!title || !text) {
    res.status(400).json({ error: "Memory title and text are required." });
    return;
  }
  const result = await retainToHindsight(bankId, [{ category, title, text, source }]);
  if (!user.isAdmin) {
    res.json({ retained: result.retained });
    return;
  }
  res.json({
    bankId,
    ...result
  });
});
app.post("/api/kb/index", kbAdminRateLimiter, async (req, res) => {
  const startedAt = Date.now();
  const user = await authenticate(req, res);
  if (!user) return;
  if (!user.isAdmin) {
    res.status(403).json({ error: "Administrator privileges required to index documents." });
    return;
  }
  const body = req.body || {};
  const docId = sanitizeIdentifier(String(body.docId || `kb-${Date.now().toString(36)}`));
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 140) : "";
  const category = typeof body.category === "string" ? body.category.trim().slice(0, 60) : "Policies";
  const rawText = typeof body.text === "string" ? body.text.trim().slice(0, 12e4) : "";
  if (!title) {
    res.status(400).json({ error: "Document title is required." });
    return;
  }
  const baseChunks = chunkDocumentServer(docId, title, category, rawText);
  let embeddingProvider = getEmbeddingStatus().provider;
  const chunksWithVectors = await Promise.all(
    baseChunks.map(async (chunk) => {
      const emb = await generateEmbedding(`${chunk.heading}
${chunk.text}`);
      embeddingProvider = emb.provider;
      return {
        id: chunk.id,
        index: chunk.index,
        heading: chunk.heading,
        text: chunk.text,
        tokenCount: chunk.tokenCount,
        embedding: emb.vector
      };
    })
  );
  setTrustedDocChunks(
    docId,
    chunksWithVectors.map((c) => ({
      ...c,
      docId,
      docTitle: title,
      category
    }))
  );
  const totalTokens = chunksWithVectors.reduce((sum, c) => sum + c.tokenCount, 0);
  res.json({
    docId,
    chunkCount: chunksWithVectors.length,
    tokenCount: totalTokens,
    embeddingProvider,
    chunks: chunksWithVectors,
    latencyMs: Date.now() - startedAt
  });
});
app.post("/api/kb/sync", kbAdminRateLimiter, async (req, res) => {
  const user = await authenticate(req, res);
  if (!user) return;
  if (!user.isAdmin) {
    res.status(403).json({ error: "Administrator privileges required." });
    return;
  }
  const body = req.body || {};
  const docs = Array.isArray(body.docs) ? body.docs.slice(0, 100) : [];
  let syncedDocs = 0;
  for (const item of docs) {
    if (!item || typeof item !== "object") continue;
    const rec = item;
    const docId = sanitizeIdentifier(String(rec.id || ""));
    const title = String(rec.title || "Document").slice(0, 140);
    const category = String(rec.category || "Policies").slice(0, 60);
    const chunks = sanitizeChunks(
      Array.isArray(rec.chunks) ? rec.chunks.map(
        (c) => c && typeof c === "object" ? { ...c, docId, docTitle: title, category } : c
      ) : []
    );
    if (docId && chunks.length > 0) {
      setTrustedDocChunks(docId, chunks);
      syncedDocs += 1;
    }
  }
  res.json({ syncedDocs, ...getTrustedKbStats() });
});
app.delete("/api/kb/:docId", kbAdminRateLimiter, async (req, res) => {
  const user = await authenticate(req, res);
  if (!user) return;
  if (!user.isAdmin) {
    res.status(403).json({ error: "Administrator privileges required." });
    return;
  }
  const docId = sanitizeIdentifier(String(req.params.docId || ""));
  const removed = deleteTrustedDocChunks(docId);
  res.json({ removed, docId });
});
app.post("/api/kb/search", aiRateLimiter, async (req, res) => {
  const startedAt = Date.now();
  const user = await authenticate(req, res);
  if (!user) return;
  const body = req.body || {};
  const query = typeof body.query === "string" ? body.query.trim().slice(0, 600) : "";
  const topK = Math.round(clampNumber(body.topK, 1, 10, 4));
  if (!query) {
    res.json({ matches: [], embeddingProvider: getEmbeddingStatus().provider, latencyMs: 0 });
    return;
  }
  const trustedRes = await searchTrustedKnowledge(query, topK, 0.18);
  if (!user.isAdmin || trustedRes.matches.length > 0 || !Array.isArray(body.chunks)) {
    res.json({
      matches: trustedRes.matches,
      ...user.isAdmin ? { embeddingProvider: trustedRes.embeddingProvider, latencyMs: Date.now() - startedAt } : {}
    });
    return;
  }
  const sanitizedAdminChunks = sanitizeChunks(body.chunks);
  const searchRes = await searchKnowledgeVectors(query, sanitizedAdminChunks, topK, 0.18);
  res.json({
    ...searchRes,
    latencyMs: Date.now() - startedAt
  });
});
app.use("/api", (err, _req, res, _next) => {
  const isSyntaxErr = err instanceof SyntaxError && "status" in err && Number(err.status) === 400;
  if (isSyntaxErr) {
    res.status(400).json({ error: "Invalid JSON request body." });
    return;
  }
  res.status(500).json({
    error: sanitizeErrorMessage(err, "An unexpected server error occurred.")
  });
});
async function startServer() {
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path2.resolve(__dirname, "dist");
    if (fs2.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get("*", (_req, res) => {
        res.sendFile(path2.join(distPath, "index.html"));
      });
    }
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`MemoraCX server listening on http://localhost:${PORT}`);
  });
}
startServer().catch(() => {
  console.error("Failed to start MemoraCX server.");
  process.exit(1);
});
