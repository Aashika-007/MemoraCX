import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { AlertCircle, Menu, Plus, RefreshCw, Search } from 'lucide-react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import {
  SEED_CONVERSATIONS,
  SEED_CUSTOMERS,
  SEED_KNOWLEDGE_DOCS,
  SEED_MEMORIES,
  SEED_SYSTEM_CONFIG,
  SEED_SYSTEM_EVENTS,
} from './data/seed';
import type {
  ActivityEventType,
  ActivityLogRecord,
  AppView,
  Conversation,
  ConversationCategory,
  Customer,
  CustomerStatus,
  KnowledgeDoc,
  Memory,
  MemoryCategory,
  NavSection,
  SystemConfig,
  SystemEvent,
} from './types/memoracx';
import {
  auth,
  signInWithGoogle,
  signOutUser,
  testConnection,
} from './lib/firebase';
import {
  appendConversationMessage,
  createActivityLogDoc,
  createConversation,
  createCustomerDoc,
  createKnowledgeDocRecord,
  createMemoryDoc,
  createSystemEventDoc,
  deleteConversationDoc,
  deleteKnowledgeDocRecord,
  deleteMemoryDoc,
  ensureCustomerProfile,
  getSystemConfigDoc,
  incrementMemoryRecallDoc,
  listActivityLogs,
  listAllUsers,
  listConversationMessages,
  listConversations,
  listKnowledgeDocs,
  listMemories,
  listSystemEvents,
  saveKnowledgeChunks,
  saveSystemConfigDoc,
  toggleEventResolvedDoc,
  toggleMemoryPinDoc,
  updateConversationMeta,
  updateConversationStatus,
  updateConversationTitle,
  updateCustomerStatus,
  updateKnowledgeDocRecord,
  updateMemoryDoc,
} from './lib/firestoreService';
import {
  fetchAdminSession,
  removeTrustedKnowledgeDoc,
  syncMemoryToHindsight,
  syncTrustedKnowledgeBase,
  type AdminSessionProfile,
  type ExtractedMemoryCandidate,
} from './lib/aiClient';
import type { MemoryActivityEntry, RetrievalMatch } from './lib/memoryEngine';
import { ChromeBackdrop } from './components/ChromeBackdrop';
import { CommandPalette } from './components/CommandPalette';
import { MagneticButton, ScrollProgressRail } from './components/MotionPrimitives';
import { Sidebar } from './components/Sidebar';
import { Frontpage } from './components/Frontpage';
import { AdminLoginView } from './components/AdminLoginView';
import { CustomerPortal } from './components/CustomerPortal';
import { OverviewDeck } from './components/OverviewDeck';
import { KnowledgeBaseView } from './components/KnowledgeBaseView';
import { MemoryCenter } from './components/MemoryCenter';
import { ConversationsView } from './components/ConversationsView';
import { CustomersView } from './components/CustomersView';
import { AnalyticsView } from './components/AnalyticsView';
import { SystemSettingsView } from './components/SystemSettingsView';

const SECTION_LABELS: Record<NavSection, string> = {
  overview: 'Overview',
  customers: 'Customers',
  conversations: 'Conversations',
  knowledge: 'Knowledge Base',
  memory: 'Memory Center',
  analytics: 'Analytics',
  settings: 'AI & System',
};

function buildMemoryActivityFromRecords(
  liveCustomers: Customer[],
  liveMemories: Memory[]
): MemoryActivityEntry[] {
  const customerMap = new Map(liveCustomers.map((c) => [c.id, c]));
  return liveMemories.slice(0, 12).map((mem) => {
    const cust = customerMap.get(mem.customerId);
    const hasRecalls = mem.recallCount > 0;
    return {
      id: `act-live-${mem.id}`,
      type: hasRecalls ? 'retrieved' : 'created',
      customerId: mem.customerId,
      customerName: cust?.name ?? 'Account',
      bankId: mem.bankId || `memoracx-customer-${mem.customerId}`,
      memoryTitle: mem.title,
      detail: hasRecalls
        ? `Recalled ${mem.recallCount} time${mem.recallCount === 1 ? '' : 's'} · source: ${mem.source}`
        : `Stored from ${mem.source}`,
      timestamp: mem.updatedAt,
    };
  });
}

export default function App() {
  // Separate role-based views: frontpage | customer-portal | admin-login | admin
  const [view, setView] = useState<AppView>(() =>
    window.location.hash === '#admin' ? 'admin-login' : 'frontpage'
  );
  const [authReady, setAuthReady] = useState(false);
  const [fbUser, setFbUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminProfile, setAdminProfile] = useState<AdminSessionProfile | null>(null);
  const [customerProfile, setCustomerProfile] = useState<Customer | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const authCheckSeqRef = useRef(0);
  const activeUidRef = useRef<string | null>(null);

  // Admin workspace data (strictly hydrated from Cloud Firestore — zero silent seed data)
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [knowledgeDocs, setKnowledgeDocs] = useState<KnowledgeDoc[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [systemConfig, setSystemConfig] = useState<SystemConfig>(SEED_SYSTEM_CONFIG);
  const [systemEvents, setSystemEvents] = useState<SystemEvent[]>([]);
  const [activityLog, setActivityLog] = useState<MemoryActivityEntry[]>([]);
  const [auditLogs, setAuditLogs] = useState<ActivityLogRecord[]>([]);

  const [dataLoading, setDataLoading] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [refreshCounter, setRefreshCounter] = useState(0);
  const loadedConvIdsRef = useRef<Set<string>>(new Set());

  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [focusedEntityId, setFocusedEntityId] = useState<string | undefined>(undefined);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Scroll-linked progress & velocity-aware chrome compression
  const scrollOffsetRef = useRef(0);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [railCompressed, setRailCompressed] = useState(false);

  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Startup Firestore connection check
  useEffect(() => {
    testConnection();
  }, []);

  const clearAdminWorkspaceState = useCallback(() => {
    setCustomers([]);
    setMemories([]);
    setKnowledgeDocs([]);
    setConversations([]);
    setSystemEvents([]);
    setActivityLog([]);
    setAuditLogs([]);
    setDataError(null);
    setFocusedEntityId(undefined);
    loadedConvIdsRef.current = new Set();
  }, []);

  // Auth readiness & backend-verified RBAC check via GET /api/admin/me
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      const seq = ++authCheckSeqRef.current;
      const previousUid = activeUidRef.current;
      activeUidRef.current = user?.uid ?? null;
      setFbUser(user);

      if (!user) {
        setIsAdmin(false);
        setAdminProfile(null);
        setCustomerProfile(null);
        clearAdminWorkspaceState();
        setAuthReady(true);
        setView((prev) =>
          prev === 'admin' ? 'admin-login' : prev === 'customer-portal' ? 'frontpage' : prev
        );
        return;
      }

      // Immediately clear previous account's privileges and admin data when switching users
      if (previousUid && previousUid !== user.uid) {
        setIsAdmin(false);
        setAdminProfile(null);
        setCustomerProfile(null);
        clearAdminWorkspaceState();
      }

      try {
        const [adminSession, profile] = await Promise.all([
          fetchAdminSession(user),
          ensureCustomerProfile(user).catch(() => null),
        ]);
        if (seq !== authCheckSeqRef.current) return;

        setCustomerProfile(profile);
        if (adminSession.ok) {
          setIsAdmin(true);
          setAdminProfile(adminSession.profile);
          setView((prev) => (prev === 'admin-login' ? 'admin' : prev));
        } else {
          setIsAdmin(false);
          setAdminProfile(null);
          clearAdminWorkspaceState();
          setView((prev) => (prev === 'admin' ? 'admin-login' : prev));
        }
      } catch {
        if (seq !== authCheckSeqRef.current) return;
        setIsAdmin(false);
        setAdminProfile(null);
        clearAdminWorkspaceState();
        setView((prev) => (prev === 'admin' ? 'admin-login' : prev));
      } finally {
        if (seq === authCheckSeqRef.current) {
          setAuthReady(true);
        }
      }
    });
    return () => unsubscribe();
  }, [clearAdminWorkspaceState]);

  // Hydrate Admin Dashboard strictly from Cloud Firestore when verified admin enters dashboard
  useEffect(() => {
    if (!authReady || !fbUser || !isAdmin || view !== 'admin') return;
    let active = true;
    async function hydrateAdminData() {
      setDataLoading(true);
      setDataError(null);
      try {
        const [fsUsers, fsConvs, fsMems, fsDocs, fsConfig, fsEvents, fsAudit] = await Promise.all([
          listAllUsers(),
          listConversations(),
          listMemories(),
          listKnowledgeDocs(),
          getSystemConfigDoc(),
          listSystemEvents(),
          listActivityLogs(120).catch(() => []),
        ]);
        if (!active) return;

        loadedConvIdsRef.current = new Set();
        setCustomers(fsUsers);
        setConversations(fsConvs);
        setMemories(fsMems);
        setKnowledgeDocs(fsDocs);
        setSystemEvents(fsEvents);
        setAuditLogs(fsAudit);
        setActivityLog(buildMemoryActivityFromRecords(fsUsers, fsMems));
        if (fsConfig) {
          setSystemConfig(fsConfig);
        }
        if (fsDocs.length > 0) {
          syncTrustedKnowledgeBase(fsDocs).catch(() => {});
        }
      } catch (err) {
        if (!active) return;
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to load workspace records from Cloud Firestore.';
        setDataError(msg);
      } finally {
        if (active) setDataLoading(false);
      }
    }
    hydrateAdminData();
    return () => {
      active = false;
    };
  }, [authReady, fbUser, isAdmin, view, refreshCounter]);

  const handleSelectConversation = useCallback(
    async (convId: string) => {
      if (!convId || loadedConvIdsRef.current.has(convId)) return;
      if (!fbUser || !isAdmin) return;
      setMessagesLoading(true);
      try {
        const msgs = await listConversationMessages(convId);
        loadedConvIdsRef.current.add(convId);
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: msgs,
                  messageCount: Math.max(c.messageCount ?? 0, msgs.length),
                }
              : c
          )
        );
      } catch (err) {
        showToast(
          err instanceof Error ? `Failed to load messages: ${err.message}` : 'Failed to load message history'
        );
      } finally {
        setMessagesLoading(false);
      }
    },
    [fbUser, isAdmin, showToast]
  );

  // Global Cmd/Ctrl + K shortcut inside admin dashboard
  useEffect(() => {
    if (view !== 'admin') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view]);

  // Inertia scroll & velocity-aware chrome compression
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let targetY = window.scrollY;
    let currentY = window.scrollY;
    let lastY = window.scrollY;
    let lastTime = performance.now();
    let rafId = 0;
    let inertiaActive = false;

    const updateMetrics = (y: number) => {
      scrollOffsetRef.current = y;
      const maxScroll = Math.max(
        1,
        document.documentElement.scrollHeight - window.innerHeight
      );
      setScrollProgress(Math.min(1, Math.max(0, y / maxScroll)));
      const now = performance.now();
      const dt = Math.max(16, now - lastTime);
      const velocity = Math.abs(y - lastY) / dt;
      lastY = y;
      lastTime = now;
      setRailCompressed(y > 64 || velocity > 0.45);
    };

    const onScroll = () => {
      if (!inertiaActive) {
        currentY = window.scrollY;
        targetY = window.scrollY;
      }
      updateMetrics(window.scrollY);
    };

    const animateInertia = () => {
      const diff = targetY - currentY;
      if (Math.abs(diff) < 0.6) {
        currentY = targetY;
        window.scrollTo({ top: currentY });
        inertiaActive = false;
        updateMetrics(currentY);
        return;
      }
      currentY += diff * 0.14;
      window.scrollTo({ top: currentY });
      updateMetrics(currentY);
      rafId = window.requestAnimationFrame(animateInertia);
    };

    const onWheel = (e: WheelEvent) => {
      if (reduced || e.ctrlKey || paletteOpen || mobileMenuOpen) return;
      const el = e.target as HTMLElement | null;
      if (el) {
        let node: HTMLElement | null = el;
        while (node && node !== document.body) {
          const style = window.getComputedStyle(node);
          const scrollableY =
            (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
            node.scrollHeight > node.clientHeight;
          const scrollableX =
            (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
            node.scrollWidth > node.clientWidth;
          if (scrollableY || (scrollableX && Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
            return;
          }
          node = node.parentElement;
        }
      }

      const maxScroll = Math.max(
        0,
        document.documentElement.scrollHeight - window.innerHeight
      );
      if (maxScroll <= 0) return;

      e.preventDefault();
      targetY = Math.max(0, Math.min(maxScroll, targetY + e.deltaY * 1.05));
      if (!inertiaActive) {
        inertiaActive = true;
        currentY = window.scrollY;
        rafId = window.requestAnimationFrame(animateInertia);
      }
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('wheel', onWheel, { passive: false });
    updateMetrics(window.scrollY);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', onWheel);
    };
  }, [paletteOpen, mobileMenuOpen]);

  const handleCustomerSignIn = async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      const cred = await signInWithGoogle();
      const profile = await ensureCustomerProfile(cred.user);
      setCustomerProfile(profile);
      setView('customer-portal');
      window.location.hash = '#portal';
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to complete sign in.'
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleAdminSignIn = async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      const cred = await signInWithGoogle();
      const seq = ++authCheckSeqRef.current;
      activeUidRef.current = cred.user.uid;
      setFbUser(cred.user);

      // Force a fresh Firebase ID token and verify admin status strictly via backend API
      const adminSession = await fetchAdminSession(cred.user, true);
      if (seq !== authCheckSeqRef.current) return;

      if (adminSession.ok) {
        setIsAdmin(true);
        setAdminProfile(adminSession.profile);
        setView('admin');
        window.location.hash = '#admin';
        showToast('Signed in as administrator');
      } else {
        setIsAdmin(false);
        setAdminProfile(null);
        clearAdminWorkspaceState();
        setView('admin-login');
        if (adminSession.status !== 403) {
          setAuthError(adminSession.error);
        }
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to complete admin sign in.'
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    authCheckSeqRef.current += 1;
    activeUidRef.current = null;
    await signOutUser();
    setFbUser(null);
    setIsAdmin(false);
    setAdminProfile(null);
    setCustomerProfile(null);
    setAuthError(null);
    clearAdminWorkspaceState();
    setView('frontpage');
    window.location.hash = '';
    showToast('Signed out');
  };

  const navigateSection = useCallback((section: NavSection, entityId?: string) => {
    setActiveSection(section);
    setFocusedEntityId(entityId);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const recordAuditLog = useCallback(
    async (input: {
      eventType: ActivityEventType;
      summary: string;
      category?: ConversationCategory;
      conversationId?: string;
      customerId?: string;
      docId?: string;
      latencyMs?: number;
      tokensUsed?: number;
      provider?: string;
      status?: 'ok' | 'warning' | 'error';
    }) => {
      if (!fbUser || !isAdmin) return;
      try {
        const saved = await createActivityLogDoc({
          eventType: input.eventType,
          summary: input.summary,
          category: input.category,
          conversationId: input.conversationId,
          customerId: input.customerId,
          docId: input.docId,
          latencyMs: input.latencyMs ?? 0,
          tokensUsed: input.tokensUsed ?? 0,
          provider: input.provider ?? 'memoracx',
          status: input.status ?? 'ok',
          actorEmail: fbUser.email || 'admin@memoracx.io',
        });
        setAuditLogs((prev) => [saved, ...prev].slice(0, 120));
      } catch {
        // Non-blocking audit persistence
      }
    },
    [fbUser, isAdmin]
  );

  // Admin handlers (sync with Firestore cleanly when possible)
  const handleAddMemory = async (input: {
    customerId: string;
    category: MemoryCategory;
    title: string;
    text: string;
    source: string;
  }) => {
    let newId = `mem-${Date.now()}`;
    if (fbUser && isAdmin) {
      try {
        newId = await createMemoryDoc(input);
      } catch {
        // Fallback local update
      }
    }
    const newMem: Memory = {
      id: newId,
      customerId: input.customerId,
      bankId: `memoracx-customer-${input.customerId}`,
      category: input.category,
      title: input.title,
      text: input.text,
      source: input.source,
      updatedAt: 'Just now',
      pinned: false,
      recallCount: 0,
    };
    setMemories((prev) => [newMem, ...prev]);
    const cust = customers.find((c) => c.id === input.customerId);
    setActivityLog((prev) => [
      {
        id: `act-${Date.now()}`,
        type: 'created',
        customerId: input.customerId,
        customerName: cust?.name ?? 'Account',
        bankId: newMem.bankId || `memoracx-customer-${input.customerId}`,
        memoryTitle: input.title,
        detail: `Stored from ${input.source}`,
        timestamp: 'Just now',
      },
      ...prev,
    ]);
    if (fbUser && isAdmin) {
      try {
        await syncMemoryToHindsight({
          customerId: input.customerId,
          category: input.category,
          title: input.title,
          text: input.text,
          source: input.source,
        });
      } catch {
        // Non-blocking when external Hindsight API is not configured
      }
      void recordAuditLog({
        eventType: 'memory_op',
        summary: `Stored memory: ${input.title}`,
        customerId: input.customerId,
        provider: 'hindsight',
        status: 'ok',
      });
    }
    showToast('Memory saved');
  };

  const handleRetainExtractedMemory = async (
    customerId: string,
    candidate: ExtractedMemoryCandidate
  ) => {
    await handleAddMemory({
      customerId,
      category: candidate.category,
      title: candidate.title,
      text: candidate.text,
      source: `AI extracted (${Math.round(candidate.confidence * 100)}% conf)`,
    });
  };

  const handleUpdateMemory = async (
    id: string,
    updates: {
      category: MemoryCategory;
      title: string;
      text: string;
      source: string;
    }
  ) => {
    const target = memories.find((m) => m.id === id);
    if (!target) return;
    setMemories((prev) =>
      prev.map((m) =>
        m.id === id
          ? {
              ...m,
              ...updates,
              updatedAt: 'Just now',
            }
          : m
      )
    );
    if (fbUser && isAdmin) {
      try {
        await updateMemoryDoc(id, updates);
      } catch {
        // Ignore if seed record is not yet in Firestore
      }
    }
    const cust = customers.find((c) => c.id === target.customerId);
    setActivityLog((prev) => [
      {
        id: `act-upd-${Date.now()}`,
        type: 'updated',
        customerId: target.customerId,
        customerName: cust?.name ?? 'Account',
        bankId: target.bankId || `memoracx-customer-${target.customerId}`,
        memoryTitle: updates.title,
        detail: `Updated ${updates.category.toLowerCase()} record (${updates.source})`,
        timestamp: 'Just now',
      },
      ...prev,
    ]);
    showToast('Memory updated');
  };

  const handleLogRetrieval = async (
    customerId: string,
    query: string,
    usedMemories: RetrievalMatch[]
  ) => {
    const cust = customers.find((c) => c.id === customerId);
    const usedIds = usedMemories.map((u) => u.memory.id);
    if (usedIds.length > 0) {
      setMemories((prev) =>
        prev.map((m) =>
          usedIds.includes(m.id) ? { ...m, recallCount: m.recallCount + 1 } : m
        )
      );
      if (fbUser && isAdmin) {
        await Promise.allSettled(
          usedIds.map((memId) => incrementMemoryRecallDoc(memId))
        );
      }
    }

    const nowLabel = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });

    const entries: MemoryActivityEntry[] =
      usedMemories.length > 0
        ? usedMemories.map((item, idx) => ({
            id: `act-ret-${Date.now()}-${idx}`,
            type: 'retrieved',
            customerId,
            customerName: cust?.name ?? 'Account',
            bankId:
              item.memory.bankId || `memoracx-customer-${customerId}`,
            memoryTitle: item.memory.title,
            detail: `AI playground query: "${query.slice(0, 72)}"`,
            score: item.score,
            timestamp: nowLabel,
          }))
        : [
            {
              id: `act-ret-miss-${Date.now()}`,
              type: 'retrieved',
              customerId,
              customerName: cust?.name ?? 'Account',
              bankId: cust?.bankId || `memoracx-customer-${customerId}`,
              memoryTitle: 'No match above threshold',
              detail: `AI playground query: "${query.slice(0, 72)}"`,
              timestamp: nowLabel,
            },
          ];

    setActivityLog((prev) => [...entries, ...prev]);
    showToast(
      usedMemories.length > 0
        ? `Logged ${usedMemories.length} memory retrieval${usedMemories.length > 1 ? 's' : ''}`
        : 'Logged retrieval check (0 above threshold)'
    );
  };

  const handleTogglePin = async (id: string) => {
    const current = memories.find((m) => m.id === id);
    if (!current) return;
    const nextPinned = !current.pinned;
    setMemories((prev) =>
      prev.map((m) => (m.id === id ? { ...m, pinned: nextPinned } : m))
    );
    if (fbUser && isAdmin) {
      try {
        await toggleMemoryPinDoc(id, nextPinned);
      } catch {
        // Ignore if seed record is not yet in Firestore
      }
    }
    const cust = customers.find((c) => c.id === current.customerId);
    setActivityLog((prev) => [
      {
        id: `act-pin-${Date.now()}`,
        type: 'pinned',
        customerId: current.customerId,
        customerName: cust?.name ?? 'Account',
        bankId: current.bankId || `memoracx-customer-${current.customerId}`,
        memoryTitle: current.title,
        detail: nextPinned ? 'Pinned to top of isolated bank' : 'Unpinned from top of bank',
        timestamp: 'Just now',
      },
      ...prev,
    ]);
  };

  const handleDeleteMemory = async (id: string) => {
    const current = memories.find((m) => m.id === id);
    setMemories((prev) => prev.filter((m) => m.id !== id));
    if (fbUser && isAdmin) {
      try {
        await deleteMemoryDoc(id);
      } catch {
        // Ignore if seed record
      }
    }
    if (current) {
      const cust = customers.find((c) => c.id === current.customerId);
      setActivityLog((prev) => [
        {
          id: `act-del-${Date.now()}`,
          type: 'deleted',
          customerId: current.customerId,
          customerName: cust?.name ?? 'Account',
          bankId: current.bankId || `memoracx-customer-${current.customerId}`,
          memoryTitle: current.title,
          detail: 'Removed from customer memory bank',
          timestamp: 'Just now',
        },
        ...prev,
      ]);
    }
    showToast('Memory removed');
  };

  const handleCreateConversation = async (
    customerId: string,
    title?: string
  ): Promise<string> => {
    const cust = customers.find((c) => c.id === customerId);
    const resolvedTitle = title || 'New support thread';
    if (!fbUser || !isAdmin) {
      showToast('Sign in as administrator to create threads');
      return '';
    }
    try {
      const id = await createConversation({
        ownerId: customerId || fbUser.uid,
        customerName: cust?.name || 'Customer',
        customerEmail: cust?.email || 'customer@example.com',
        title: resolvedTitle,
        channel: 'Web Chat',
      });
      const greeting =
        'Thread opened. Ask about orders, preferences, or prior issues to test grounded memory recall.';
      const msgId = await appendConversationMessage({
        conversationId: id,
        authorId: fbUser.uid,
        role: 'assistant',
        content: greeting,
      });
      const newConv: Conversation = {
        id,
        customerId: customerId || fbUser.uid,
        customerName: cust?.name || 'Customer',
        customerEmail: cust?.email || 'customer@example.com',
        title: resolvedTitle,
        channel: 'Web Chat',
        status: 'Open',
        updatedAt: Date.now(),
        updatedLabel: 'Just now',
        messageCount: 1,
        aiMessageCount: 1,
        messages: [
          {
            id: msgId,
            role: 'assistant',
            content: greeting,
            timestamp: new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            }),
          },
        ],
      };
      loadedConvIdsRef.current.add(id);
      setConversations((prev) => [newConv, ...prev]);
      showToast('Conversation created');
      return id;
    } catch (err) {
      showToast(
        err instanceof Error ? `Create failed: ${err.message}` : 'Unable to create conversation'
      );
      return '';
    }
  };

  const handleRenameConversation = async (id: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, title: trimmed } : c))
    );
    if (fbUser && isAdmin) {
      try {
        await updateConversationTitle(id, trimmed);
        showToast('Conversation renamed');
      } catch (err) {
        showToast(
          err instanceof Error ? `Rename failed: ${err.message}` : 'Unable to rename conversation'
        );
      }
    }
  };

  const handleDeleteConversation = async (id: string) => {
    const previous = conversations;
    setConversations((prev) => prev.filter((c) => c.id !== id));
    loadedConvIdsRef.current.delete(id);
    if (fbUser && isAdmin) {
      try {
        await deleteConversationDoc(id);
        showToast('Conversation deleted');
      } catch (err) {
        setConversations(previous);
        showToast(
          err instanceof Error ? `Delete failed: ${err.message}` : 'Unable to delete conversation'
        );
      }
    }
  };

  const handleUpdateConversationStatus = async (
    id: string,
    status: Conversation['status']
  ) => {
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, status } : c))
    );
    if (fbUser && isAdmin) {
      try {
        await updateConversationStatus(id, status);
      } catch {
        // Ignore seed-only records
      }
    }
    showToast(`Thread marked ${status}`);
  };

  const handleAddKnowledgeDoc = async (docItem: KnowledgeDoc) => {
    setKnowledgeDocs((prev) => [docItem, ...prev]);
    if (fbUser && isAdmin) {
      try {
        await createKnowledgeDocRecord(docItem);
        if (docItem.chunks.length > 0) {
          await saveKnowledgeChunks(docItem.id, docItem.chunks);
        }
        void recordAuditLog({
          eventType: 'kb_upload',
          summary: `Uploaded ${docItem.title} (${docItem.processingStatus || docItem.status})`,
          docId: docItem.id,
          tokensUsed: docItem.tokenCount,
          provider: docItem.ingestMode || docItem.embeddingProvider || 'local-indexed',
          status:
            docItem.processingStatus === 'Failed'
              ? 'error'
              : docItem.processingStatus === 'Pending' || docItem.processingStatus === 'Processing'
                ? 'warning'
                : 'ok',
        });
        showToast(
          docItem.processingStatus === 'Ready'
            ? `Uploaded & indexed ${docItem.fileName}`
            : docItem.processingStatus === 'Failed'
              ? `Upload saved with error: ${docItem.fileName}`
              : `Submitted ${docItem.fileName} (${docItem.processingStatus})`
        );
        return;
      } catch (err) {
        showToast(
          err instanceof Error
            ? `Saved locally; Firestore write failed: ${err.message}`
            : 'Saved locally; unable to persist metadata to Firestore'
        );
        return;
      }
    }
    showToast(`Uploaded ${docItem.fileName}`);
  };

  const handleUpdateKnowledgeDocStatus = useCallback(
    async (docId: string, updates: Partial<KnowledgeDoc>) => {
      setKnowledgeDocs((prev) =>
        prev.map((d) =>
          d.id === docId
            ? {
                ...d,
                ...updates,
                updatedAt: 'Just now',
              }
            : d
        )
      );
      if (fbUser && isAdmin) {
        try {
          await updateKnowledgeDocRecord(docId, {
            status: updates.status,
            processingStatus: updates.processingStatus,
            processingError: updates.processingError,
            previewText: updates.previewText,
            hindsightDocId: updates.hindsightDocId,
            operationId: updates.operationId,
          });
        } catch {
          // Non-blocking status sync failure
        }
      }
    },
    [fbUser, isAdmin]
  );

  const handleReindexKnowledgeDoc = async (
    docId: string,
    updated?: Partial<KnowledgeDoc>
  ) => {
    const target = knowledgeDocs.find((d) => d.id === docId);
    if (!target) return;
    const hasChunks = (updated?.chunks ?? target.chunks).length > 0;
    const merged: KnowledgeDoc = {
      ...target,
      ...updated,
      status: hasChunks ? 'Indexed' : 'Needs Review',
      processingStatus: updated?.processingStatus ?? (hasChunks ? 'Ready' : 'Failed'),
      updatedAt: 'Just now',
    };
    setKnowledgeDocs((prev) =>
      prev.map((d) => (d.id === docId ? merged : d))
    );
    if (fbUser && isAdmin) {
      try {
        await updateKnowledgeDocRecord(docId, {
          status: merged.status,
          processingStatus: merged.processingStatus,
          processingError: merged.processingError,
          chunkCount: merged.chunkCount,
          tokenCount: merged.tokenCount,
          previewText: merged.previewText,
        });
        if (updated?.chunks && updated.chunks.length > 0) {
          await saveKnowledgeChunks(docId, updated.chunks);
        }
        void recordAuditLog({
          eventType: 'kb_upload',
          summary: `Re-indexed ${merged.title} (${merged.chunkCount} passages)`,
          docId: merged.id,
          tokensUsed: merged.tokenCount,
          provider: merged.embeddingProvider || 'local-dense-hash',
          status: 'ok',
        });
      } catch {
        // Ignore seed-only records
      }
    }
    showToast(`Re-indexed ${target.title}`);
  };

  const handleLogKbRetrieval = (
    query: string,
    matchCount: number,
    latencyMs: number,
    provider: string
  ) => {
    void recordAuditLog({
      eventType: 'kb_retrieval',
      summary: `KB search "${query.slice(0, 80)}" (${matchCount} hits)`,
      latencyMs,
      provider,
      status: matchCount > 0 ? 'ok' : 'warning',
    });
  };

  const handleDeleteKnowledgeDoc = async (docId: string) => {
    const target = knowledgeDocs.find((d) => d.id === docId);
    setKnowledgeDocs((prev) => prev.filter((d) => d.id !== docId));
    if (fbUser && isAdmin) {
      try {
        await deleteKnowledgeDocRecord(docId);
      } catch {
        // Ignore seed-only records
      }
      removeTrustedKnowledgeDoc(docId, target?.hindsightDocId).catch(() => {});
    }
    showToast('Document removed from Knowledge Base');
  };

  const handleUpdateConversationMeta = async (
    id: string,
    updates: {
      category?: ConversationCategory;
      csatRating?: number;
      handoffRequested?: boolean;
      handoffAgent?: string;
    }
  ) => {
    const targetConv = conversations.find((c) => c.id === id);
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, ...updates } : c))
    );
    if (fbUser && isAdmin) {
      try {
        await updateConversationMeta(id, updates);
      } catch {
        // Ignore seed-only records
      }
    }
    if (updates.handoffRequested === true) {
      void recordAuditLog({
        eventType: 'handoff',
        summary: `Escalated "${targetConv?.title || id}" to ${updates.handoffAgent || 'Tier-2 Specialist'}`,
        category: updates.category ?? targetConv?.category,
        conversationId: id,
        customerId: targetConv?.customerId,
        provider: 'human-handoff',
        status: 'warning',
      });
      showToast('Escalated to Tier-2 human specialist');
    } else if (updates.handoffRequested === false) {
      showToast('Returned thread to AI assistant');
    } else if (typeof updates.csatRating === 'number') {
      void recordAuditLog({
        eventType: 'csat_rating',
        summary: `Rated "${targetConv?.title || id}" ${updates.csatRating}/5 stars`,
        category: updates.category ?? targetConv?.category,
        conversationId: id,
        customerId: targetConv?.customerId,
        provider: 'csat',
        status: updates.csatRating <= 2 ? 'warning' : 'ok',
      });
      showToast(`CSAT rating saved (${updates.csatRating}/5)`);
    } else if (updates.category) {
      showToast(`Categorized as ${updates.category}`);
    }
  };

  const handleSendMessage = async (
    conversationId: string,
    text: string,
    recalledMemoryIds: string[],
    reply: string,
    citedKnowledgeIds: string[] = [],
    pipelineMeta?: {
      provider: string;
      bankId: string;
      latencyMs: number;
      recallSource: string;
      tokensUsed?: number;
      autoCategory?: ConversationCategory;
      insufficientKnowledge?: boolean;
    }
  ) => {
    const stamp = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
    const optimisticUserMsgId = `u-${Date.now()}`;
    const optimisticAssistantMsgId = `a-${Date.now() + 1}`;
    const activeConv = conversations.find((c) => c.id === conversationId);
    setMemories((prev) =>
      prev.map((m) =>
        recalledMemoryIds.includes(m.id)
          ? { ...m, recallCount: m.recallCount + 1 }
          : m
      )
    );
    if (recalledMemoryIds.length > 0) {
      if (fbUser && isAdmin) {
        recalledMemoryIds.forEach((memId) => {
          incrementMemoryRecallDoc(memId).catch(() => {});
        });
      }
      const recalledEntries: MemoryActivityEntry[] = recalledMemoryIds
        .map((memId, idx) => {
          const mem = memories.find((m) => m.id === memId);
          if (!mem) return null;
          const cust = customers.find((c) => c.id === mem.customerId);
          return {
            id: `act-chat-${Date.now()}-${idx}`,
            type: 'retrieved' as const,
            customerId: mem.customerId,
            customerName: cust?.name ?? 'Account',
            bankId: mem.bankId || `memoracx-customer-${mem.customerId}`,
            memoryTitle: mem.title,
            detail: `Recalled in thread for query: "${text.slice(0, 68)}"`,
            timestamp: stamp,
          };
        })
        .filter((e): e is NonNullable<typeof e> => e !== null);
      if (recalledEntries.length > 0) {
        setActivityLog((prev) => [...recalledEntries, ...prev]);
      }
    }
    if (citedKnowledgeIds.length > 0) {
      setKnowledgeDocs((prev) =>
        prev.map((d) => {
          if (!citedKnowledgeIds.includes(d.id)) return d;
          const nextRecall = d.recallCount + 1;
          if (fbUser && isAdmin) {
            updateKnowledgeDocRecord(d.id, { recallCount: nextRecall }).catch(() => {});
          }
          return { ...d, recallCount: nextRecall };
        })
      );
    }
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== conversationId) return c;
        return {
          ...c,
          updatedAt: Date.now(),
          updatedLabel: 'Just now',
          messageCount: (c.messageCount ?? c.messages.length) + 2,
          aiMessageCount: (c.aiMessageCount ?? 0) + 1,
          messages: [
            ...c.messages,
            { id: optimisticUserMsgId, role: 'user', content: text, timestamp: stamp },
            {
              id: optimisticAssistantMsgId,
              role: 'assistant',
              content: reply,
              timestamp: stamp,
              recalledMemoryIds,
              citedKnowledgeIds,
            },
          ],
        };
      })
    );
    if (fbUser && isAdmin) {
      try {
        await appendConversationMessage({
          conversationId,
          authorId: fbUser.uid,
          role: 'user',
          content: text,
        });
        await appendConversationMessage({
          conversationId,
          authorId: fbUser.uid,
          role: 'assistant',
          content: reply,
          recalledMemoryIds,
        });
        void recordAuditLog({
          eventType: pipelineMeta ? 'ai_response' : 'api_error',
          summary: pipelineMeta
            ? `AI reply in "${activeConv?.title || conversationId}" (${citedKnowledgeIds.length} KB, ${recalledMemoryIds.length} mem)`
            : `Fallback/error response in "${activeConv?.title || conversationId}"`,
          category: pipelineMeta?.autoCategory ?? activeConv?.category,
          conversationId,
          customerId: activeConv?.customerId,
          latencyMs: pipelineMeta?.latencyMs ?? 0,
          tokensUsed: pipelineMeta?.tokensUsed ?? 0,
          provider: pipelineMeta?.provider ?? 'error',
          status: pipelineMeta
            ? pipelineMeta.insufficientKnowledge
              ? 'warning'
              : 'ok'
            : 'error',
        });
      } catch (err) {
        void recordAuditLog({
          eventType: 'api_error',
          summary: `Message sync failed in "${activeConv?.title || conversationId}"`,
          conversationId,
          provider: 'firestore',
          status: 'error',
        });
        showToast(
          err instanceof Error
            ? `Message sync failed: ${err.message}`
            : 'Unable to persist message to Firestore'
        );
      }
    }
  };

  const handleAddCustomer = async (input: {
    name: string;
    email: string;
    company: string;
    plan: 'Starter' | 'Growth' | 'Enterprise';
    status: CustomerStatus;
  }) => {
    if (!fbUser || !isAdmin) {
      showToast('Sign in as administrator to add customers');
      return;
    }
    try {
      const created = await createCustomerDoc(input);
      setCustomers((prev) => [created, ...prev]);
      showToast(`Added ${created.name} to Firestore`);
    } catch (err) {
      showToast(
        err instanceof Error ? `Add customer failed: ${err.message}` : 'Unable to save customer'
      );
    }
  };

  const handleUpdateCustomerStatus = async (
    customerId: string,
    status: CustomerStatus
  ) => {
    setCustomers((prev) =>
      prev.map((c) => (c.id === customerId ? { ...c, status } : c))
    );
    if (fbUser && isAdmin) {
      try {
        await updateCustomerStatus(customerId, status);
      } catch {
        // Ignore seed-only records
      }
    }
    showToast(`Account status set to ${status}`);
  };

  const handleSaveConfig = async (next: SystemConfig) => {
    setSystemConfig({ ...next, updatedLabel: 'Just now' });
    if (fbUser && isAdmin) {
      try {
        await saveSystemConfigDoc(next, fbUser.uid);
        showToast('Saved AI config to Firestore');
        return;
      } catch {
        // Fall through
      }
    }
    showToast('AI configuration updated');
  };

  const handleToggleEventResolved = async (id: string, resolved: boolean) => {
    setSystemEvents((prev) =>
      prev.map((e) => (e.id === id ? { ...e, resolved } : e))
    );
    if (fbUser && isAdmin) {
      try {
        await toggleEventResolvedDoc(id, resolved);
      } catch {
        // Ignore seed-only event
      }
    }
    showToast(resolved ? 'Event marked resolved' : 'Event reopened');
  };

  const handleRefreshWorkspace = () => {
    loadedConvIdsRef.current = new Set();
    setFocusedEntityId(undefined);
    setRefreshCounter((c) => c + 1);
    showToast('Refreshing from Firestore...');
  };

  const handleSeedDatabase = async () => {
    if (!fbUser || !isAdmin || seeding) return;
    setSeeding(true);
    setDataError(null);
    try {
      const custIdMap = new Map<string, string>();
      for (const sc of SEED_CUSTOMERS) {
        const created = await createCustomerDoc({
          name: sc.name,
          email: sc.email,
          company: sc.company,
          plan: sc.plan,
          status: sc.status,
        });
        custIdMap.set(sc.id, created.id);
      }

      const memIdMap = new Map<string, string>();
      for (const sm of SEED_MEMORIES) {
        const mappedCustomerId = custIdMap.get(sm.customerId) || fbUser.uid;
        const newMemId = await createMemoryDoc({
          customerId: mappedCustomerId,
          category: sm.category,
          title: sm.title,
          text: sm.text,
          source: sm.source,
        });
        if (sm.pinned) {
          await toggleMemoryPinDoc(newMemId, true);
        }
        memIdMap.set(sm.id, newMemId);
      }

      for (const sd of SEED_KNOWLEDGE_DOCS) {
        await createKnowledgeDocRecord({
          ...sd,
          id: `kb-${Date.now().toString(36)}-${Math.floor(Math.random() * 999)}`,
          uploadedBy: fbUser.email || 'admin',
        });
      }

      for (const sconv of SEED_CONVERSATIONS) {
        const mappedOwnerId = custIdMap.get(sconv.customerId) || fbUser.uid;
        const cust = SEED_CUSTOMERS.find((c) => c.id === sconv.customerId);
        const convId = await createConversation({
          ownerId: mappedOwnerId,
          customerName: sconv.customerName || cust?.name || 'Customer',
          customerEmail: sconv.customerEmail || cust?.email || 'customer@example.com',
          title: sconv.title,
          channel: sconv.channel,
        });
        await updateConversationMeta(convId, {
          status: sconv.status,
          category: sconv.category,
          csatRating: sconv.csatRating,
          handoffRequested: sconv.handoffRequested,
          handoffAgent: sconv.handoffAgent,
        });
        for (const msg of sconv.messages) {
          await appendConversationMessage({
            conversationId: convId,
            authorId: fbUser.uid,
            role: msg.role,
            content: msg.content,
            recalledMemoryIds: msg.recalledMemoryIds
              ?.map((oldId) => memIdMap.get(oldId))
              .filter((id): id is string => Boolean(id)),
          });
        }
      }

      for (const se of SEED_SYSTEM_EVENTS) {
        await createSystemEventDoc({
          serviceName: se.serviceName,
          severity: se.severity,
          code: se.code,
          message: se.message,
        });
      }

      loadedConvIdsRef.current = new Set();
      setRefreshCounter((c) => c + 1);
      showToast('Starter records saved to Cloud Firestore');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Unable to populate starter records in Firestore.';
      setDataError(msg);
      showToast('Failed to populate starter records');
    } finally {
      setSeeding(false);
    }
  };

  const primaryAction = () => {
    if (activeSection === 'conversations') {
      void handleCreateConversation(
        customers[0]?.id ?? fbUser?.uid ?? 'customer',
        'New support thread'
      ).then((id) => {
        if (id) setFocusedEntityId(id);
      });
    } else if (activeSection === 'knowledge') {
      navigateSection('analytics');
    } else if (activeSection === 'memory') {
      navigateSection('conversations');
    } else {
      navigateSection('memory');
    }
  };

  const primaryLabel =
    activeSection === 'conversations'
      ? 'New thread'
      : activeSection === 'knowledge'
        ? 'View analytics'
        : activeSection === 'memory'
          ? 'Open chat'
          : 'Add memory';

  const openAlerts = systemEvents.filter(
    (e) => !e.resolved && (e.severity === 'error' || e.severity === 'warning')
  ).length;

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative min-h-screen w-full text-[#e8edf5]">
        {/* Interactive obsidian + liquid-chrome ambient background */}
        <ChromeBackdrop scrollOffsetRef={scrollOffsetRef} />
        <ScrollProgressRail progress={scrollProgress} />

        {!authReady ? (
          <div className="relative z-10 flex min-h-screen items-center justify-center">
            <div className="text-sm text-[#8d9bb2]">Initializing MemoraCX...</div>
          </div>
        ) : view === 'frontpage' ? (
          <Frontpage
            onCustomerSignIn={handleCustomerSignIn}
            onGoToAdminLogin={() => {
              setAuthError(null);
              setView(isAdmin ? 'admin' : 'admin-login');
              window.location.hash = '#admin';
            }}
            onEnterCustomerPortal={() => {
              setView('customer-portal');
              window.location.hash = '#portal';
            }}
            onEnterAdminDashboard={() => {
              if (isAdmin) {
                setView('admin');
                window.location.hash = '#admin';
              } else {
                setView('admin-login');
              }
            }}
            signedInEmail={fbUser?.email}
            isAdmin={isAdmin}
            authBusy={authBusy}
            authError={authError}
          />
        ) : view === 'admin-login' ? (
          <AdminLoginView
            onAdminSignIn={handleAdminSignIn}
            onBackToFrontpage={() => {
              setAuthError(null);
              setView('frontpage');
              window.location.hash = '';
            }}
            onOpenCustomerPortal={() => {
              setView('customer-portal');
              window.location.hash = '#portal';
            }}
            onSignOut={handleSignOut}
            signedInEmail={fbUser?.email}
            isAdmin={isAdmin}
            authBusy={authBusy}
            authError={authError}
          />
        ) : view === 'customer-portal' && fbUser && customerProfile ? (
          <CustomerPortal
            profile={customerProfile}
            onSignOut={handleSignOut}
            onBackToFrontpage={() => {
              setView('frontpage');
              window.location.hash = '';
            }}
            onToast={showToast}
          />
        ) : view === 'admin' && fbUser && isAdmin ? (
          <>
            <Sidebar
              active={activeSection}
              onSelect={(section) => navigateSection(section)}
              compressed={railCompressed}
              mobileOpen={mobileMenuOpen}
              onCloseMobile={() => setMobileMenuOpen(false)}
              onResetWorkspace={handleRefreshWorkspace}
              onSignOut={handleSignOut}
              onBackToFrontpage={() => {
                setView('frontpage');
                window.location.hash = '';
              }}
              adminEmail={adminProfile?.email ?? fbUser.email}
              counts={{
                memories: memories.length,
                knowledgeDocs: knowledgeDocs.length,
                openConversations: conversations.filter((c) => c.status !== 'Resolved')
                  .length,
                customers: customers.length,
                openAlerts,
              }}
            />

            <div
              className={`relative z-10 min-h-screen transition-[padding-left] duration-300 ease-out ${
                railCompressed ? 'lg:pl-[216px]' : 'lg:pl-[232px]'
              }`}
            >
              <header
                className={`sticky top-0 z-20 border-b border-white/[0.06] bg-[#07090e]/70 backdrop-blur-xl transition-[height] duration-300 ease-out ${
                  railCompressed ? 'h-14' : 'h-16'
                }`}
              >
                <div className="mx-auto flex h-full w-full max-w-[1280px] items-center justify-between gap-4 px-5 sm:px-8 lg:px-10">
                  <div className="flex min-w-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setMobileMenuOpen(true)}
                      aria-label="Open navigation"
                      className="chrome-focus rounded-lg p-1.5 text-[#a3b0c4] hover:bg-white/[0.06] hover:text-white lg:hidden"
                    >
                      <Menu className="h-5 w-5" />
                    </button>
                    <div className="flex min-w-0 items-center gap-2 text-sm whitespace-nowrap">
                      <span className="hidden text-[#6f7e94] sm:inline">Admin</span>
                      <span className="hidden text-[#434f64] sm:inline" aria-hidden="true">
                        /
                      </span>
                      <span className="font-display font-semibold text-[#f1f5f9] truncate">
                        {SECTION_LABELS[activeSection]}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <button
                      type="button"
                      onClick={() => setPaletteOpen(true)}
                      className="chrome-focus flex items-center gap-2 rounded-lg border border-white/[0.09] bg-white/[0.03] px-3 py-1.5 text-xs text-[#94a3b8] transition-colors hover:border-white/20 hover:bg-white/[0.06] hover:text-white whitespace-nowrap shrink-0"
                    >
                      <Search className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Search</span>
                      <span className="hidden font-mono text-[10px] text-[#6d7b91] md:inline">
                        ⌘K
                      </span>
                    </button>

                    <MagneticButton
                      variant="chrome"
                      onClick={primaryAction}
                      strength={4}
                      className="rounded-lg px-3.5 py-1.5 text-xs sm:text-[13px]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{primaryLabel}</span>
                    </MagneticButton>
                  </div>
                </div>
              </header>

              <main className="mx-auto w-full max-w-[1280px] px-5 pb-14 pt-8 sm:px-8 lg:px-10">
                {dataError && (
                  <div
                    role="alert"
                    className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#f87171]/35 bg-[#f87171]/10 px-4 py-3 text-sm text-[#fecaca]"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <AlertCircle className="h-4 w-4 shrink-0 text-[#f87171]" />
                      <span className="truncate">{dataError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={handleRefreshWorkspace}
                      className="chrome-focus inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-white hover:bg-white/[0.12]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Retry
                    </button>
                  </div>
                )}

                <AnimatePresence mode="wait">
                  <motion.div
                    key={activeSection}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                  >
                    {activeSection === 'overview' && (
                      <OverviewDeck
                        customers={customers}
                        memories={memories}
                        knowledgeDocs={knowledgeDocs}
                        conversations={conversations}
                        events={systemEvents}
                        loading={dataLoading}
                        seeding={seeding}
                        onSeedDatabase={handleSeedDatabase}
                        onNavigate={navigateSection}
                      />
                    )}

                    {activeSection === 'knowledge' && (
                      <KnowledgeBaseView
                        docs={knowledgeDocs}
                        loading={dataLoading}
                        adminEmail={fbUser.email}
                        onAddDoc={handleAddKnowledgeDoc}
                        onUpdateDocStatus={handleUpdateKnowledgeDocStatus}
                        onReindexDoc={handleReindexKnowledgeDoc}
                        onDeleteDoc={handleDeleteKnowledgeDoc}
                        onLogKbRetrieval={handleLogKbRetrieval}
                      />
                    )}

                    {activeSection === 'memory' && (
                      <MemoryCenter
                        memories={memories}
                        customers={customers}
                        activityLog={activityLog}
                        focusedMemoryId={focusedEntityId}
                        onAddMemory={handleAddMemory}
                        onUpdateMemory={handleUpdateMemory}
                        onTogglePin={handleTogglePin}
                        onDeleteMemory={handleDeleteMemory}
                        onReorderMemories={setMemories}
                      />
                    )}

                    {activeSection === 'conversations' && (
                      <ConversationsView
                        conversations={conversations}
                        customers={customers}
                        memories={memories}
                        knowledgeDocs={knowledgeDocs}
                        systemConfig={systemConfig}
                        initialConversationId={focusedEntityId}
                        messagesLoading={messagesLoading}
                        onSelectConversation={handleSelectConversation}
                        onCreateConversation={handleCreateConversation}
                        onRenameConversation={handleRenameConversation}
                        onDeleteConversation={handleDeleteConversation}
                        onUpdateStatus={handleUpdateConversationStatus}
                        onUpdateMeta={handleUpdateConversationMeta}
                        onSendMessage={handleSendMessage}
                        onRetainExtractedMemory={handleRetainExtractedMemory}
                        onJumpToMemory={(memId) => navigateSection('memory', memId)}
                        onJumpToKnowledge={() => navigateSection('knowledge')}
                      />
                    )}

                    {activeSection === 'customers' && (
                      <CustomersView
                        customers={customers}
                        memories={memories}
                        conversations={conversations}
                        activityLog={activityLog}
                        initialCustomerId={focusedEntityId}
                        onAddCustomer={handleAddCustomer}
                        onUpdateCustomerStatus={handleUpdateCustomerStatus}
                        onUpdateMemory={handleUpdateMemory}
                        onDeleteMemory={handleDeleteMemory}
                        onOpenMemoryBank={(memId) => navigateSection('memory', memId)}
                        onOpenConversation={(convId) =>
                          navigateSection('conversations', convId)
                        }
                      />
                    )}

                    {activeSection === 'analytics' && (
                      <AnalyticsView
                        customers={customers}
                        conversations={conversations}
                        memories={memories}
                        knowledgeDocs={knowledgeDocs}
                        events={systemEvents}
                        activityLogs={auditLogs}
                        onOpenConversation={(convId) =>
                          navigateSection('conversations', convId)
                        }
                        onAssignHandoff={(convId, agent) =>
                          void handleUpdateConversationMeta(convId, {
                            handoffRequested: true,
                            handoffAgent: agent || 'Tier-2 Specialist',
                          })
                        }
                      />
                    )}

                    {activeSection === 'settings' && (
                      <SystemSettingsView
                        config={systemConfig}
                        events={systemEvents}
                        customers={customers}
                        memories={memories}
                        knowledgeDocs={knowledgeDocs}
                        onSaveConfig={handleSaveConfig}
                        onToggleEventResolved={handleToggleEventResolved}
                        onLogRetrieval={handleLogRetrieval}
                        onRetainExtractedMemory={handleRetainExtractedMemory}
                      />
                    )}
                  </motion.div>
                </AnimatePresence>
              </main>
            </div>

            <CommandPalette
              open={paletteOpen}
              onClose={() => setPaletteOpen(false)}
              onNavigate={navigateSection}
              memories={memories}
              conversations={conversations}
              customers={customers}
            />
          </>
        ) : (
          <AdminLoginView
            onAdminSignIn={handleAdminSignIn}
            onBackToFrontpage={() => {
              setAuthError(null);
              setView('frontpage');
              window.location.hash = '';
            }}
            onOpenCustomerPortal={() => {
              setView('customer-portal');
              window.location.hash = '#portal';
            }}
            onSignOut={handleSignOut}
            signedInEmail={fbUser?.email}
            isAdmin={isAdmin}
            authBusy={authBusy}
            authError={authError}
          />
        )}

        <AnimatePresence>
          {toast && (
            <motion.div
              initial={{ opacity: 0, y: 16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 360, damping: 28 }}
              role="status"
              aria-live="polite"
              className="glass-panel-elevated rim-highlight fixed bottom-5 right-5 z-50 rounded-xl px-4 py-2.5 text-xs font-medium text-[#eef2f8]"
            >
              {toast}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
