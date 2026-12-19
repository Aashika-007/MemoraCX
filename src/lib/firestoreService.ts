import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { ref as storageRef, uploadBytes } from 'firebase/storage';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
  storage,
} from './firebase';
import type {
  ActivityEventType,
  ActivityLogRecord,
  ChatMessage,
  Conversation,
  ConversationCategory,
  Customer,
  CustomerStatus,
  KnowledgeCategory,
  KnowledgeChunk,
  KnowledgeDoc,
  KnowledgeDocType,
  KnowledgeProcessingStatus,
  KnowledgeStatus,
  Memory,
  MemoryCategory,
  SystemConfig,
  SystemEvent,
} from '../types/memoracx';

function sanitizeId(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128) || 'item';
}

function makeBankId(uid: string): string {
  return `memoracx-customer-${uid.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}`.slice(0, 160);
}

function formatTs(ts: unknown): string {
  if (!ts) return 'Just now';
  if (typeof (ts as Timestamp).toDate === 'function') {
    const d = (ts as Timestamp).toDate();
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return 'Just now';
}

function formatTime(ts: unknown): string {
  if (!ts) return 'Now';
  if (typeof (ts as Timestamp).toDate === 'function') {
    return (ts as Timestamp)
      .toDate()
      .toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return 'Now';
}

/** Check if the authenticated Firebase user has trusted Admin RBAC privilege. */
export async function checkIsAdmin(user: User | null): Promise<boolean> {
  if (!user || !user.emailVerified) return false;
  if (user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()) {
    return true;
  }
  const path = `admins/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch {
    // Non-admins get denied or absent doc — strictly treat as false
    return false;
  }
}

/** Ensure a customer profile exists in Firestore with immutable role='customer'. */
export async function ensureCustomerProfile(user: User): Promise<Customer> {
  const uid = sanitizeId(user.uid);
  const path = `users/${uid}`;
  try {
    const ref = doc(db, 'users', uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const d = snap.data();
      return {
        id: uid,
        bankId: String(d.bankId || makeBankId(uid)),
        name: String(d.displayName || user.displayName || 'Customer'),
        email: String(d.email || user.email || ''),
        company: String(d.company || 'Workspace'),
        status: (d.status as CustomerStatus) || 'Active',
        plan: (d.plan as Customer['plan']) || 'Starter',
        joinedAt: formatTs(d.createdAt),
        lastSeen: 'Online',
        resolvedCount: Number(d.resolvedCount || 0),
        conversationCount: Number(d.conversationCount || 0),
      };
    }

    const bankId = makeBankId(uid);
    const displayName = (user.displayName || user.email?.split('@')[0] || 'Customer').slice(0, 100);
    const email = (user.email || 'user@example.com').slice(0, 200);
    await setDoc(ref, {
      uid,
      email,
      displayName,
      company: 'Customer Account',
      role: 'customer',
      status: 'Active',
      plan: 'Starter',
      bankId,
      resolvedCount: 0,
      conversationCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastActiveAt: serverTimestamp(),
    });

    return {
      id: uid,
      bankId,
      name: displayName,
      email,
      company: 'Customer Account',
      status: 'Active',
      plan: 'Starter',
      joinedAt: 'Today',
      lastSeen: 'Just now',
      resolvedCount: 0,
      conversationCount: 0,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listAllUsers(): Promise<Customer[]> {
  const path = 'users';
  try {
    const snap = await getDocs(query(collection(db, path), limit(100)));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        bankId: String(data.bankId || makeBankId(d.id)),
        name: String(data.displayName || 'Customer'),
        email: String(data.email || ''),
        company: String(data.company || ''),
        status: (data.status as CustomerStatus) || 'Active',
        plan: (data.plan as Customer['plan']) || 'Starter',
        joinedAt: formatTs(data.createdAt),
        lastSeen: formatTs(data.lastActiveAt || data.updatedAt),
        resolvedCount: Number(data.resolvedCount || 0),
        conversationCount: Number(data.conversationCount || 0),
        createdAtMs:
          data.createdAt && typeof (data.createdAt as Timestamp).toMillis === 'function'
            ? (data.createdAt as Timestamp).toMillis()
            : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createCustomerDoc(input: {
  name: string;
  email: string;
  company: string;
  plan: Customer['plan'];
  status: CustomerStatus;
}): Promise<Customer> {
  const slug = input.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  const uid = sanitizeId(`${slug || 'customer'}-${Date.now().toString(36)}`);
  const bankId = makeBankId(uid);
  const path = `users/${uid}`;
  try {
    await setDoc(doc(db, 'users', uid), {
      uid,
      email: input.email.trim().slice(0, 200),
      displayName: input.name.trim().slice(0, 100),
      company: input.company.trim().slice(0, 100) || 'Independent',
      role: 'customer',
      status: input.status,
      plan: input.plan,
      bankId,
      resolvedCount: 0,
      conversationCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastActiveAt: serverTimestamp(),
    });
    return {
      id: uid,
      bankId,
      name: input.name.trim(),
      email: input.email.trim(),
      company: input.company.trim() || 'Independent',
      plan: input.plan,
      status: input.status,
      joinedAt: 'Today',
      lastSeen: 'Just now',
      resolvedCount: 0,
      conversationCount: 0,
      createdAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCustomerStatus(
  userId: string,
  status: CustomerStatus
): Promise<void> {
  const safeId = sanitizeId(userId);
  const path = `users/${safeId}`;
  try {
    await updateDoc(doc(db, 'users', safeId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listConversations(
  ownerUid?: string
): Promise<Conversation[]> {
  const path = 'conversations';
  try {
    const q = ownerUid
      ? query(
          collection(db, path),
          where('ownerId', '==', ownerUid),
          limit(50)
        )
      : query(collection(db, path), limit(50));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const updatedMs =
          data.updatedAt && typeof (data.updatedAt as Timestamp).toMillis === 'function'
            ? (data.updatedAt as Timestamp).toMillis()
            : Date.now();
        return {
          id: d.id,
          customerId: String(data.ownerId || ''),
          customerName: String(data.customerName || 'Customer'),
          customerEmail: String(data.customerEmail || ''),
          title: String(data.title || 'Conversation'),
          channel: (data.channel as Conversation['channel']) || 'Web Chat',
          status: (data.status as Conversation['status']) || 'Open',
          category: data.category as ConversationCategory | undefined,
          csatRating: typeof data.csatRating === 'number' ? data.csatRating : undefined,
          handoffRequested: Boolean(data.handoffRequested),
          handoffAgent: data.handoffAgent ? String(data.handoffAgent) : undefined,
          updatedAt: updatedMs,
          updatedLabel: formatTime(data.updatedAt),
          messageCount: Number(data.messageCount || 0),
          aiMessageCount: Number(data.aiMessageCount || 0),
          messages: [],
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listConversationMessages(
  conversationId: string
): Promise<ChatMessage[]> {
  const safeConvId = sanitizeId(conversationId);
  const path = `conversations/${safeConvId}/messages`;
  try {
    const q = query(
      collection(db, 'conversations', safeConvId, 'messages'),
      orderBy('createdAt', 'asc'),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        role: (data.role as 'user' | 'assistant') || 'user',
        content: String(data.content || ''),
        timestamp: formatTime(data.createdAt),
        recalledMemoryIds: Array.isArray(data.recalledMemoryIds)
          ? data.recalledMemoryIds.slice(0, 10)
          : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createConversation(input: {
  ownerId: string;
  customerName: string;
  customerEmail: string;
  title: string;
  channel?: Conversation['channel'];
}): Promise<string> {
  const id = `conv-${Date.now()}-${Math.floor(Math.random() * 999)}`;
  const path = `conversations/${id}`;
  try {
    await setDoc(doc(db, 'conversations', id), {
      ownerId: sanitizeId(input.ownerId),
      customerName: input.customerName.slice(0, 100) || 'Customer',
      customerEmail: input.customerEmail.slice(0, 200) || 'user@example.com',
      title: input.title.slice(0, 120) || 'Support thread',
      channel: input.channel || 'Web Chat',
      status: 'Open',
      messageCount: 0,
      aiMessageCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function appendConversationMessage(input: {
  conversationId: string;
  authorId: string;
  role: 'user' | 'assistant';
  content: string;
  recalledMemoryIds?: string[];
}): Promise<string> {
  const safeConv = sanitizeId(input.conversationId);
  const msgId = `msg-${Date.now()}-${Math.floor(Math.random() * 999)}`;
  const path = `conversations/${safeConv}/messages/${msgId}`;
  try {
    await setDoc(doc(db, 'conversations', safeConv, 'messages', msgId), {
      authorId: sanitizeId(input.authorId),
      role: input.role,
      content: input.content.slice(0, 4000),
      recalledMemoryIds: (input.recalledMemoryIds || []).slice(0, 10),
      createdAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'conversations', safeConv), {
      messageCount: increment(1),
      aiMessageCount: input.role === 'assistant' ? increment(1) : increment(0),
      updatedAt: serverTimestamp(),
    });
    return msgId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateConversationStatus(
  conversationId: string,
  status: Conversation['status']
): Promise<void> {
  const safeConv = sanitizeId(conversationId);
  const path = `conversations/${safeConv}`;
  try {
    await updateDoc(doc(db, 'conversations', safeConv), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateConversationTitle(
  conversationId: string,
  title: string
): Promise<void> {
  const safeConv = sanitizeId(conversationId);
  const path = `conversations/${safeConv}`;
  try {
    await updateDoc(doc(db, 'conversations', safeConv), {
      title: title.trim().slice(0, 120) || 'Support thread',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteConversationDoc(conversationId: string): Promise<void> {
  const safeConv = sanitizeId(conversationId);
  const path = `conversations/${safeConv}`;
  try {
    await deleteDoc(doc(db, 'conversations', safeConv));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listMemories(customerUid?: string): Promise<Memory[]> {
  const path = 'memories';
  try {
    const q = customerUid
      ? query(
          collection(db, path),
          where('customerId', '==', customerUid),
          limit(100)
        )
      : query(collection(db, path), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        customerId: String(data.customerId || ''),
        bankId: String(data.bankId || makeBankId(String(data.customerId || ''))),
        category: (data.category as MemoryCategory) || 'Preference',
        title: String(data.title || 'Memory'),
        text: String(data.text || ''),
        source: String(data.source || 'Portal'),
        pinned: Boolean(data.pinned),
        recallCount: Number(data.recallCount || 0),
        updatedAt: formatTs(data.updatedAt),
        createdAtMs:
          data.createdAt && typeof (data.createdAt as Timestamp).toMillis === 'function'
            ? (data.createdAt as Timestamp).toMillis()
            : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createMemoryDoc(input: {
  customerId: string;
  category: MemoryCategory;
  title: string;
  text: string;
  source: string;
}): Promise<string> {
  const safeCust = sanitizeId(input.customerId);
  const id = `mem-${Date.now()}-${Math.floor(Math.random() * 999)}`;
  const path = `memories/${id}`;
  try {
    await setDoc(doc(db, 'memories', id), {
      customerId: safeCust,
      bankId: makeBankId(safeCust),
      category: input.category,
      title: input.title.slice(0, 120),
      text: input.text.slice(0, 2000),
      source: input.source.slice(0, 120) || 'Support Desk',
      pinned: false,
      recallCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function toggleMemoryPinDoc(memoryId: string, nextPinned: boolean): Promise<void> {
  const safeId = sanitizeId(memoryId);
  const path = `memories/${safeId}`;
  try {
    await updateDoc(doc(db, 'memories', safeId), {
      pinned: nextPinned,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateMemoryDoc(
  memoryId: string,
  updates: {
    category: MemoryCategory;
    title: string;
    text: string;
    source: string;
  }
): Promise<void> {
  const safeId = sanitizeId(memoryId);
  const path = `memories/${safeId}`;
  try {
    await updateDoc(doc(db, 'memories', safeId), {
      category: updates.category,
      title: updates.title.slice(0, 120),
      text: updates.text.slice(0, 2000),
      source: updates.source.slice(0, 120) || 'Support Desk',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function incrementMemoryRecallDoc(memoryId: string): Promise<void> {
  const safeId = sanitizeId(memoryId);
  const path = `memories/${safeId}`;
  try {
    await updateDoc(doc(db, 'memories', safeId), {
      recallCount: increment(1),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteMemoryDoc(memoryId: string): Promise<void> {
  const safeId = sanitizeId(memoryId);
  const path = `memories/${safeId}`;
  try {
    await deleteDoc(doc(db, 'memories', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function getSystemConfigDoc(): Promise<SystemConfig | null> {
  const path = 'systemConfig/ai';
  try {
    const snap = await getDoc(doc(db, 'systemConfig', 'ai'));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      groqModel: (d.groqModel as SystemConfig['groqModel']) || 'llama-3.3-70b-versatile',
      temperature: Number(d.temperature ?? 0.35),
      maxTokens: Number(d.maxTokens ?? 1024),
      systemPrompt: String(d.systemPrompt || ''),
      recallTopK: Number(d.recallTopK ?? 5),
      recallThreshold: Number(d.recallThreshold ?? 0.68),
      memoryEnabled: Boolean(d.memoryEnabled ?? true),
      updatedBy: String(d.updatedBy || ''),
      updatedLabel: formatTs(d.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveSystemConfigDoc(
  config: SystemConfig,
  adminUid: string
): Promise<void> {
  const path = 'systemConfig/ai';
  try {
    await setDoc(doc(db, 'systemConfig', 'ai'), {
      groqModel: config.groqModel,
      temperature: Math.min(2, Math.max(0, Number(config.temperature))),
      maxTokens: Math.min(8192, Math.max(128, Math.round(Number(config.maxTokens)))),
      systemPrompt: config.systemPrompt.slice(0, 3000),
      recallTopK: Math.min(20, Math.max(1, Math.round(Number(config.recallTopK)))),
      recallThreshold: Math.min(1, Math.max(0, Number(config.recallThreshold))),
      memoryEnabled: Boolean(config.memoryEnabled),
      updatedBy: sanitizeId(adminUid),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listSystemEvents(): Promise<SystemEvent[]> {
  const path = 'systemEvents';
  try {
    const snap = await getDocs(query(collection(db, path), limit(50)));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        serviceName: (data.serviceName as SystemEvent['serviceName']) || 'Groq API',
        severity: (data.severity as SystemEvent['severity']) || 'info',
        code: String(data.code || ''),
        message: String(data.message || ''),
        resolved: Boolean(data.resolved),
        timestamp: formatTime(data.createdAt),
        createdAtMs:
          data.createdAt && typeof (data.createdAt as Timestamp).toMillis === 'function'
            ? (data.createdAt as Timestamp).toMillis()
            : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createSystemEventDoc(input: {
  serviceName: SystemEvent['serviceName'];
  severity: SystemEvent['severity'];
  code: string;
  message: string;
}): Promise<string> {
  const id = `evt-${Date.now()}-${Math.floor(Math.random() * 999)}`;
  const path = `systemEvents/${id}`;
  try {
    await setDoc(doc(db, 'systemEvents', id), {
      serviceName: input.serviceName,
      severity: input.severity,
      code: input.code.slice(0, 40),
      message: input.message.slice(0, 500),
      resolved: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function toggleEventResolvedDoc(
  eventId: string,
  resolved: boolean
): Promise<void> {
  const safeId = sanitizeId(eventId);
  const path = `systemEvents/${safeId}`;
  try {
    await updateDoc(doc(db, 'systemEvents', safeId), {
      resolved,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateConversationMeta(
  conversationId: string,
  updates: {
    category?: ConversationCategory;
    csatRating?: number;
    handoffRequested?: boolean;
    handoffAgent?: string;
    status?: Conversation['status'];
  }
): Promise<void> {
  const safeId = sanitizeId(conversationId);
  const path = `conversations/${safeId}`;
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.category) payload.category = updates.category;
  if (typeof updates.csatRating === 'number') {
    payload.csatRating = Math.min(5, Math.max(1, Math.round(updates.csatRating)));
  }
  if (typeof updates.handoffRequested === 'boolean') {
    payload.handoffRequested = updates.handoffRequested;
  }
  if (typeof updates.handoffAgent === 'string') {
    payload.handoffAgent = updates.handoffAgent.slice(0, 100);
  }
  if (updates.status) payload.status = updates.status;

  try {
    await updateDoc(doc(db, 'conversations', safeId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listKnowledgeChunks(docId: string): Promise<KnowledgeChunk[]> {
  const safeDocId = sanitizeId(docId);
  const path = `knowledgeDocs/${safeDocId}/chunks`;
  try {
    const snap = await getDocs(
      query(collection(db, 'knowledgeDocs', safeDocId, 'chunks'), orderBy('index', 'asc'), limit(60))
    );
    return snap.docs.map((d) => {
      const data = d.data();
      let embedding: number[] | undefined;
      if (typeof data.embeddingJson === 'string' && data.embeddingJson.trim()) {
        try {
          const parsed = JSON.parse(data.embeddingJson);
          if (Array.isArray(parsed)) {
            embedding = parsed.map((n) => Number(n)).filter((n) => Number.isFinite(n));
          }
        } catch {
          embedding = undefined;
        }
      }
      const heading = String(data.heading || 'Section');
      const pageMatch = heading.match(/\bPage\s+(\d+)\b/i);
      const page = pageMatch ? Number(pageMatch[1]) : undefined;
      return {
        id: d.id,
        index: Number(data.index || 1),
        heading,
        text: String(data.text || ''),
        tokenCount: Number(data.tokenCount || 0),
        page,
        section: heading,
        embedding,
      };
    });
  } catch {
    return [];
  }
}

export async function saveKnowledgeChunks(
  docId: string,
  chunks: KnowledgeChunk[]
): Promise<void> {
  const safeDocId = sanitizeId(docId);
  for (const chunk of chunks.slice(0, 40)) {
    const safeChunkId = sanitizeId(chunk.id || `${safeDocId}-c${chunk.index}`);
    const path = `knowledgeDocs/${safeDocId}/chunks/${safeChunkId}`;
    const embeddingJson = Array.isArray(chunk.embedding) && chunk.embedding.length > 0
      ? JSON.stringify(chunk.embedding).slice(0, 3950)
      : undefined;
    const baseHeading = (chunk.heading || chunk.section || 'Section').trim();
    const headingWithRef =
      chunk.page && !/\bpage\s+\d+/i.test(baseHeading)
        ? `Page ${chunk.page} · ${baseHeading}`
        : baseHeading;
    try {
      await setDoc(doc(db, 'knowledgeDocs', safeDocId, 'chunks', safeChunkId), {
        index: Math.max(1, Math.round(chunk.index)),
        heading: headingWithRef.slice(0, 120),
        text: (chunk.text || ' ').slice(0, 2000),
        tokenCount: Math.max(0, Math.round(chunk.tokenCount)),
        ...(embeddingJson ? { embeddingJson } : {}),
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }
}

const ALLOWED_KB_EXTENSIONS = new Set(['.pdf', '.docx', '.txt', '.md', '.markdown']);
const ALLOWED_KB_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
  'text/x-markdown',
  '',
]);
const MAX_KB_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

export async function uploadKnowledgeFileToStorage(
  docId: string,
  file: File
): Promise<{ storagePath: string }> {
  if (file.size <= 0 || file.size > MAX_KB_UPLOAD_BYTES) {
    throw new Error('Knowledge base uploads must be between 1 byte and 10 MB.');
  }
  const lowerName = file.name.toLowerCase();
  const dotIdx = lowerName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';
  if (!ALLOWED_KB_EXTENSIONS.has(ext)) {
    throw new Error('Unsupported file format. Only PDF, DOCX, TXT, and MD files are allowed.');
  }
  const normalizedMime = (file.type || '').toLowerCase();
  if (!ALLOWED_KB_MIME_TYPES.has(normalizedMime)) {
    throw new Error('Unsupported file MIME type for knowledge base upload.');
  }

  const safeDocId = sanitizeId(docId);
  const safeName = file.name
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 120) || 'document.txt';
  const storagePath = `knowledge/${safeDocId}/${safeName}`;
  const targetRef = storageRef(storage, storagePath);
  await uploadBytes(targetRef, file, {
    contentType: normalizedMime || 'application/octet-stream',
  });
  return { storagePath };
}

export async function listKnowledgeDocs(): Promise<KnowledgeDoc[]> {
  const path = 'knowledgeDocs';
  try {
    const snap = await getDocs(query(collection(db, path), limit(100)));
    const docs = await Promise.all(
      snap.docs.map(async (d) => {
        const data = d.data();
        const preview = String(data.previewText || '');
        const title = String(data.title || 'Untitled Document');
        const subChunks = await listKnowledgeChunks(d.id);
        const fallbackChunks: KnowledgeChunk[] = preview
          ? [
              {
                id: `${d.id}-c1`,
                index: 1,
                heading: `${title} · Summary`,
                text: preview,
                tokenCount: Math.max(12, Math.round(preview.length / 4)),
              },
            ]
          : [];
        const hasVectors = subChunks.some((c) => Array.isArray(c.embedding) && c.embedding.length > 0);
        const legacyStatus = (data.status as KnowledgeStatus) || 'Indexed';
        const processingStatus: KnowledgeProcessingStatus =
          data.processingStatus === 'Pending' ||
          data.processingStatus === 'Processing' ||
          data.processingStatus === 'Ready' ||
          data.processingStatus === 'Failed'
            ? data.processingStatus
            : legacyStatus === 'Processing'
              ? 'Processing'
              : legacyStatus === 'Needs Review'
                ? 'Failed'
                : 'Ready';
        return {
          id: d.id,
          title,
          fileName: String(data.fileName || 'document.txt'),
          fileType: (data.fileType as KnowledgeDocType) || 'TXT',
          category: (data.category as KnowledgeCategory) || 'Policies',
          sizeBytes: Number(data.sizeBytes || 0),
          status: legacyStatus,
          chunkCount: Math.max(Number(data.chunkCount || 0), subChunks.length || fallbackChunks.length),
          tokenCount: Number(data.tokenCount || 0),
          previewText: preview,
          chunks: subChunks.length > 0 ? subChunks : fallbackChunks,
          storagePath: data.storagePath ? String(data.storagePath) : undefined,
          storageKey: data.storageKey ? String(data.storageKey) : undefined,
          orgId: data.orgId ? String(data.orgId) : undefined,
          bankId: data.bankId ? String(data.bankId) : undefined,
          hindsightDocId: data.hindsightDocId ? String(data.hindsightDocId) : undefined,
          operationId: data.operationId ? String(data.operationId) : undefined,
          processingStatus,
          processingError: data.processingError ? String(data.processingError) : undefined,
          uploaderId: data.uploaderId ? String(data.uploaderId) : undefined,
          mimeType: data.mimeType ? String(data.mimeType) : undefined,
          ingestMode:
            data.ingestMode === 'hindsight-kb' || data.ingestMode === 'local-indexed'
              ? data.ingestMode
              : undefined,
          embeddingProvider:
            data.ingestMode === 'hindsight-kb'
              ? 'hindsight-kb'
              : hasVectors
                ? 'vector-indexed'
                : undefined,
          uploadedBy: String(data.uploadedBy || 'admin'),
          updatedAt: formatTs(data.updatedAt),
          recallCount: Number(data.recallCount || 0),
        };
      })
    );
    return docs;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createKnowledgeDocRecord(docItem: KnowledgeDoc): Promise<void> {
  const safeId = sanitizeId(docItem.id);
  const path = `knowledgeDocs/${safeId}`;
  try {
    await setDoc(doc(db, 'knowledgeDocs', safeId), {
      title: docItem.title.slice(0, 140),
      fileName: docItem.fileName.slice(0, 180),
      fileType: docItem.fileType,
      category: docItem.category,
      sizeBytes: Math.max(0, Math.round(docItem.sizeBytes)),
      status: docItem.status,
      chunkCount: Math.max(0, Math.round(docItem.chunkCount)),
      tokenCount: Math.max(0, Math.round(docItem.tokenCount)),
      previewText: docItem.previewText.slice(0, 2000),
      ...(docItem.storagePath ? { storagePath: docItem.storagePath.slice(0, 300) } : {}),
      ...(docItem.storageKey ? { storageKey: docItem.storageKey.slice(0, 180) } : {}),
      ...(docItem.orgId ? { orgId: docItem.orgId.slice(0, 64) } : {}),
      ...(docItem.bankId ? { bankId: docItem.bankId.slice(0, 160) } : {}),
      ...(docItem.hindsightDocId ? { hindsightDocId: docItem.hindsightDocId.slice(0, 160) } : {}),
      ...(docItem.operationId ? { operationId: docItem.operationId.slice(0, 160) } : {}),
      ...(docItem.processingStatus ? { processingStatus: docItem.processingStatus } : {}),
      ...(docItem.processingError ? { processingError: docItem.processingError.slice(0, 500) } : {}),
      ...(docItem.uploaderId ? { uploaderId: docItem.uploaderId.slice(0, 128) } : {}),
      ...(docItem.mimeType ? { mimeType: docItem.mimeType.slice(0, 120) } : {}),
      ...(docItem.ingestMode ? { ingestMode: docItem.ingestMode } : {}),
      uploadedBy: docItem.uploadedBy.slice(0, 128) || 'admin',
      recallCount: Math.max(0, Math.round(docItem.recallCount)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateKnowledgeDocRecord(
  docId: string,
  updates: {
    status?: KnowledgeStatus;
    chunkCount?: number;
    tokenCount?: number;
    previewText?: string;
    recallCount?: number;
    processingStatus?: KnowledgeProcessingStatus;
    processingError?: string;
    hindsightDocId?: string;
    operationId?: string;
  }
): Promise<void> {
  const safeId = sanitizeId(docId);
  const path = `knowledgeDocs/${safeId}`;
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.status) payload.status = updates.status;
  if (typeof updates.chunkCount === 'number') payload.chunkCount = Math.max(0, Math.round(updates.chunkCount));
  if (typeof updates.tokenCount === 'number') payload.tokenCount = Math.max(0, Math.round(updates.tokenCount));
  if (typeof updates.previewText === 'string') payload.previewText = updates.previewText.slice(0, 2000);
  if (typeof updates.recallCount === 'number') payload.recallCount = Math.max(0, Math.round(updates.recallCount));
  if (updates.processingStatus) payload.processingStatus = updates.processingStatus;
  if (typeof updates.processingError === 'string') {
    payload.processingError = updates.processingError.slice(0, 500);
  }
  if (typeof updates.hindsightDocId === 'string') {
    payload.hindsightDocId = updates.hindsightDocId.slice(0, 160);
  }
  if (typeof updates.operationId === 'string') {
    payload.operationId = updates.operationId.slice(0, 160);
  }

  try {
    await updateDoc(doc(db, 'knowledgeDocs', safeId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteKnowledgeDocRecord(docId: string): Promise<void> {
  const safeId = sanitizeId(docId);
  const path = `knowledgeDocs/${safeId}`;
  try {
    await deleteDoc(doc(db, 'knowledgeDocs', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createActivityLogDoc(input: {
  eventType: ActivityEventType;
  summary: string;
  category?: ConversationCategory;
  conversationId?: string;
  customerId?: string;
  docId?: string;
  latencyMs: number;
  tokensUsed: number;
  provider: string;
  status: 'ok' | 'warning' | 'error';
  actorEmail: string;
}): Promise<ActivityLogRecord> {
  const id = `log-${Date.now()}-${Math.floor(Math.random() * 999)}`;
  const path = `activityLogs/${id}`;
  const safeEmail = input.actorEmail && input.actorEmail.includes('@')
    ? input.actorEmail.slice(0, 200)
    : 'admin@memoracx.io';
  const payload: Record<string, unknown> = {
    eventType: input.eventType,
    summary: input.summary.trim().slice(0, 240) || 'Platform event',
    latencyMs: Math.min(600000, Math.max(0, Math.round(input.latencyMs || 0))),
    tokensUsed: Math.min(1000000, Math.max(0, Math.round(input.tokensUsed || 0))),
    provider: (input.provider || 'memoracx').slice(0, 60),
    status: input.status,
    actorEmail: safeEmail,
    createdAt: serverTimestamp(),
  };
  if (input.category) payload.category = input.category;
  if (input.conversationId) payload.conversationId = sanitizeId(input.conversationId);
  if (input.customerId) payload.customerId = sanitizeId(input.customerId);
  if (input.docId) payload.docId = sanitizeId(input.docId);

  try {
    await setDoc(doc(db, 'activityLogs', id), payload);
    return {
      id,
      eventType: input.eventType,
      summary: String(payload.summary),
      category: input.category,
      conversationId: input.conversationId,
      customerId: input.customerId,
      docId: input.docId,
      latencyMs: Number(payload.latencyMs),
      tokensUsed: Number(payload.tokensUsed),
      provider: String(payload.provider),
      status: input.status,
      actorEmail: safeEmail,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      createdAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listActivityLogs(limitCount = 120): Promise<ActivityLogRecord[]> {
  const path = 'activityLogs';
  try {
    const snap = await getDocs(
      query(collection(db, path), orderBy('createdAt', 'desc'), limit(limitCount))
    );
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        eventType: (data.eventType as ActivityEventType) || 'ai_response',
        summary: String(data.summary || ''),
        category: data.category as ConversationCategory | undefined,
        conversationId: data.conversationId ? String(data.conversationId) : undefined,
        customerId: data.customerId ? String(data.customerId) : undefined,
        docId: data.docId ? String(data.docId) : undefined,
        latencyMs: Number(data.latencyMs || 0),
        tokensUsed: Number(data.tokensUsed || 0),
        provider: String(data.provider || 'memoracx'),
        status: (data.status as ActivityLogRecord['status']) || 'ok',
        actorEmail: String(data.actorEmail || 'admin@memoracx.io'),
        timestamp: formatTime(data.createdAt),
        createdAtMs:
          data.createdAt && typeof (data.createdAt as Timestamp).toMillis === 'function'
            ? (data.createdAt as Timestamp).toMillis()
            : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
