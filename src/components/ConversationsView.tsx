import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Brain,
  Check,
  Pencil,
  Plus,
  Search,
  Send,
  Star,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { retrieveKnowledgeChunks } from '../lib/knowledgeEngine';
import {
  runAiSupportPipeline,
  type AiRespondResult,
  type ExtractedMemoryCandidate,
} from '../lib/aiClient';
import type {
  Conversation,
  ConversationCategory,
  Customer,
  KnowledgeDoc,
  Memory,
  SystemConfig,
} from '../types/memoracx';
import { MagneticButton } from './MotionPrimitives';

interface ConversationsViewProps {
  conversations: Conversation[];
  customers: Customer[];
  memories: Memory[];
  knowledgeDocs: KnowledgeDoc[];
  systemConfig: SystemConfig;
  initialConversationId?: string;
  messagesLoading?: boolean;
  onSelectConversation?: (id: string) => void;
  onCreateConversation: (customerId: string, title?: string) => string | Promise<string>;
  onRenameConversation: (id: string, title: string) => void;
  onDeleteConversation: (id: string) => void;
  onUpdateStatus?: (id: string, status: Conversation['status']) => void;
  onUpdateMeta?: (
    id: string,
    updates: {
      category?: ConversationCategory;
      csatRating?: number;
      handoffRequested?: boolean;
      handoffAgent?: string;
    }
  ) => void;
  onSendMessage: (
    conversationId: string,
    text: string,
    recalledMemoryIds: string[],
    reply: string,
    citedKnowledgeIds?: string[],
    pipelineMeta?: {
      provider: string;
      bankId: string;
      latencyMs: number;
      recallSource: string;
      tokensUsed?: number;
      autoCategory?: ConversationCategory;
      insufficientKnowledge?: boolean;
      extraction?: AiRespondResult['extraction'];
    }
  ) => void;
  onRetainExtractedMemory?: (
    customerId: string,
    candidate: ExtractedMemoryCandidate
  ) => Promise<void> | void;
  onJumpToMemory: (memoryId: string) => void;
  onJumpToKnowledge: () => void;
}

export function ConversationsView({
  conversations,
  customers,
  memories,
  knowledgeDocs,
  systemConfig,
  initialConversationId,
  messagesLoading = false,
  onSelectConversation,
  onCreateConversation,
  onRenameConversation,
  onDeleteConversation,
  onUpdateStatus,
  onUpdateMeta,
  onSendMessage,
  onRetainExtractedMemory,
  onJumpToMemory,
  onJumpToKnowledge,
}: ConversationsViewProps) {
  const [selectedId, setSelectedId] = useState<string>(
    initialConversationId || conversations[0]?.id || ''
  );
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'All' | 'Open' | 'Follow-up' | 'Handoff' | 'Resolved'
  >('All');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [lastTrace, setLastTrace] = useState<AiRespondResult | null>(null);
  const [savedCandidateKeys, setSavedCandidateKeys] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialConversationId && conversations.some((c) => c.id === initialConversationId)) {
      setSelectedId(initialConversationId);
    }
  }, [initialConversationId, conversations]);

  useEffect(() => {
    if (!conversations.some((c) => c.id === selectedId)) {
      setSelectedId(conversations[0]?.id || '');
    }
  }, [conversations, selectedId]);

  useEffect(() => {
    setLastTrace(null);
    if (selectedId && onSelectConversation) {
      onSelectConversation(selectedId);
    }
  }, [selectedId, onSelectConversation]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === selectedId) ?? null,
    [conversations, selectedId]
  );

  const activeCustomer = useMemo(
    () => customers.find((c) => c.id === activeConversation?.customerId) ?? null,
    [customers, activeConversation]
  );

  const customerMemories = useMemo(
    () =>
      activeCustomer
        ? memories.filter((m) => m.customerId === activeCustomer.id)
        : [],
    [memories, activeCustomer]
  );

  const filteredList = useMemo(() => {
    const q = search.trim().toLowerCase();
    return conversations.filter((c) => {
      if (statusFilter === 'Handoff' && !c.handoffRequested) return false;
      if (
        statusFilter !== 'All' &&
        statusFilter !== 'Handoff' &&
        c.status !== statusFilter
      ) {
        return false;
      }
      if (!q) return true;
      const cust = customers.find((cu) => cu.id === c.customerId);
      return (
        c.title.toLowerCase().includes(q) ||
        c.status.toLowerCase().includes(q) ||
        (c.category ?? '').toLowerCase().includes(q) ||
        cust?.name.toLowerCase().includes(q) ||
        cust?.company.toLowerCase().includes(q)
      );
    });
  }, [conversations, customers, search, statusFilter]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeConversation?.messages.length]);

  const handleCreate = async () => {
    const fallbackCustomer = customers[0]?.id || '';
    const nextId = await onCreateConversation(fallbackCustomer, 'New support thread');
    if (nextId) setSelectedId(nextId);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversation || !draft.trim() || sending) return;
    const text = draft.trim();
    const kbMatches = retrieveKnowledgeChunks(text, knowledgeDocs, 3);
    setSending(true);
    try {
      const result = await runAiSupportPipeline({
        customerId: activeConversation.customerId,
        message: text,
        history: activeConversation.messages,
        config: systemConfig,
        autoRetain: false,
      });

      setLastTrace(result);
      if (
        onUpdateMeta &&
        result.autoCategory &&
        result.autoCategory !== 'General' &&
        (!activeConversation.category || activeConversation.category === 'General')
      ) {
        onUpdateMeta(activeConversation.id, { category: result.autoCategory });
      }
      const serverCitedDocIds =
        result.sources.length > 0
          ? result.sources.map((s) => s.id)
          : Array.from(new Set(kbMatches.map((k) => k.doc.id)));
      onSendMessage(
        activeConversation.id,
        text,
        result.recalledMemoryRefs.map((m) => m.id),
        result.reply,
        serverCitedDocIds,
        {
          provider: result.provider ?? 'server-pipeline',
          bankId: result.bankId ?? '',
          latencyMs: result.latencyMs ?? 0,
          recallSource: result.recallSource ?? 'firestore-isolated',
          tokensUsed: result.estimatedTokens,
          autoCategory: result.autoCategory,
          insufficientKnowledge: result.insufficientKnowledge,
          extraction: result.extraction,
        }
      );
      setDraft('');
    } catch (err) {
      const fallbackMsg =
        err instanceof Error
          ? `AI pipeline unavailable: ${err.message}`
          : 'Unable to reach AI backend pipeline.';
      onSendMessage(
        activeConversation.id,
        text,
        [],
        fallbackMsg,
        Array.from(new Set(kbMatches.map((k) => k.doc.id)))
      );
      setDraft('');
    } finally {
      setSending(false);
    }
  };

  const startRename = (conv: Conversation) => {
    setEditingId(conv.id);
    setEditTitle(conv.title);
  };

  const commitRename = () => {
    if (editingId && editTitle.trim()) {
      onRenameConversation(editingId, editTitle.trim());
    }
    setEditingId(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight chrome-text sm:text-[28px]">
            Conversations
          </h1>
          <p className="mt-1 text-sm text-[#8d9bb2]">
            {conversations.length} threads with inline memory recall.
          </p>
        </div>

        <MagneticButton variant="chrome" onClick={handleCreate} className="rounded-lg self-start sm:self-auto">
          <Plus className="h-4 w-4" />
          New thread
        </MagneticButton>
      </div>

      {/* Equal-Height Desktop Split Pane */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:h-[calc(100vh-13.5rem)] lg:min-h-[540px] lg:max-h-[760px]">
        {/* Left Thread List */}
        <div className="glass-panel rim-highlight flex min-h-0 flex-col rounded-2xl p-4 lg:col-span-4">
          <div className="relative shrink-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#738299]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search threads..."
              className="chrome-focus w-full rounded-lg border border-white/[0.09] bg-[#080a0f]/80 py-2 pl-9 pr-3 text-sm text-white placeholder:text-[#68768c]"
            />
          </div>

          <div className="mt-2.5 flex flex-wrap gap-1 shrink-0">
            {(['All', 'Open', 'Follow-up', 'Handoff', 'Resolved'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setStatusFilter(f)}
                className={`chrome-focus rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  statusFilter === f
                    ? 'chrome-surface text-[#07090d]'
                    : 'text-[#7e8da4] hover:bg-white/[0.05] hover:text-white'
                }`}
              >
                {f}
              </button>
            ))}
          </div>

          <div className="mt-3 flex-1 space-y-1 overflow-y-auto pr-1">
            {filteredList.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#7c8ba2]">
                No threads match your search.
              </div>
            ) : (
              filteredList.map((conv) => {
                const cust = customers.find((c) => c.id === conv.customerId);
                const active = conv.id === activeConversation?.id;
                const isEditing = editingId === conv.id;
                return (
                  <div
                    key={conv.id}
                    className={`group relative rounded-xl border px-3 py-3 transition-colors ${
                      active
                        ? 'border-white/15 chrome-surface-dark'
                        : 'border-transparent hover:border-white/[0.06] hover:bg-white/[0.03]'
                    }`}
                  >
                    {isEditing ? (
                      <div className="flex items-center gap-2">
                        <input
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitRename();
                            if (e.key === 'Escape') setEditingId(null);
                          }}
                          autoFocus
                          className="chrome-focus w-full rounded-lg border border-white/20 bg-[#06070a] px-2.5 py-1 text-sm text-white"
                        />
                        <button
                          type="button"
                          onClick={commitRename}
                          aria-label="Confirm rename"
                          className="chrome-focus rounded-lg p-1.5 text-[#dce3ee] hover:bg-white/10"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setSelectedId(conv.id)}
                        className="chrome-focus w-full text-left"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="truncate text-sm font-medium text-[#edf2f8]">
                            {conv.title}
                          </span>
                          <span className="font-mono text-[11px] text-[#75849a] tabular shrink-0">
                            {conv.updatedLabel}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-xs text-[#7d8ca3] truncate">
                          <span>{cust?.name ?? conv.customerName ?? 'Customer'}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular">
                            {conv.messageCount ?? conv.messages.length} msgs
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className={conv.handoffRequested ? 'text-[#fcd34d]' : ''}>
                            {conv.handoffRequested ? 'Handoff' : conv.status}
                          </span>
                        </div>
                      </button>
                    )}

                    {!isEditing && (
                      <div className="mt-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        <button
                          type="button"
                          onClick={() => startRename(conv)}
                          className="chrome-focus inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[#9aa8bd] hover:bg-white/[0.06] hover:text-white"
                        >
                          <Pencil className="h-3 w-3" />
                          Rename
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteConversation(conv.id)}
                          className="chrome-focus inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[#9aa8bd] hover:bg-white/[0.06] hover:text-[#fca5a5]"
                        >
                          <Trash2 className="h-3 w-3" />
                          Delete
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Active Conversation Stream */}
        <div className="glass-panel rim-highlight flex min-h-0 flex-col rounded-2xl lg:col-span-8">
          {!activeConversation ? (
            <div className="flex flex-1 flex-col items-center justify-center p-10 text-center">
              <h3 className="font-display text-lg font-semibold text-white">
                No conversation selected
              </h3>
              <p className="mt-2 text-sm text-[#8a99b0]">
                Pick a thread on the left or create a new one to test live memory
                recall.
              </p>
            </div>
          ) : (
            <>
              {/* Thread Header */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] px-6 py-4">
                <div className="min-w-0">
                  <h2 className="truncate font-display text-base font-semibold text-[#f1f5f9]">
                    {activeConversation.title}
                  </h2>
                  <p className="mt-0.5 text-xs text-[#8493a9]">
                    {activeCustomer?.name ?? 'Customer'} · {activeCustomer?.company} ·{' '}
                    {activeConversation.channel} · {customerMemories.length} memories linked
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {onUpdateMeta && (
                    <>
                      <select
                        value={activeConversation.category ?? 'General'}
                        onChange={(e) =>
                          onUpdateMeta(activeConversation.id, {
                            category: e.target.value as ConversationCategory,
                          })
                        }
                        aria-label="Conversation category"
                        className="chrome-focus rounded-lg border border-white/10 bg-[#0b0e15] px-2.5 py-1 text-xs text-white"
                      >
                        <option value="Billing">Billing</option>
                        <option value="Technical">Technical</option>
                        <option value="Product">Product</option>
                        <option value="Account">Account</option>
                        <option value="Orders">Orders</option>
                        <option value="Compliance">Compliance</option>
                        <option value="General">General</option>
                      </select>

                      <button
                        type="button"
                        onClick={() =>
                          onUpdateMeta(activeConversation.id, {
                            handoffRequested: !activeConversation.handoffRequested,
                            handoffAgent: !activeConversation.handoffRequested
                              ? 'Tier-2 Specialist'
                              : '',
                          })
                        }
                        className={`chrome-focus inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                          activeConversation.handoffRequested
                            ? 'border-[#fcd34d]/40 bg-[#fcd34d]/10 text-[#fcd34d]'
                            : 'border-white/10 text-[#cbd5e1] hover:bg-white/[0.06] hover:text-white'
                        }`}
                      >
                        <UserCheck className="h-3.5 w-3.5" />
                        {activeConversation.handoffRequested ? 'Assigned Tier-2' : 'Human handoff'}
                      </button>

                      <div
                        className="inline-flex items-center gap-0.5 rounded-lg border border-white/10 bg-[#0b0e15] px-2 py-1"
                        aria-label="Customer satisfaction rating"
                      >
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            onClick={() =>
                              onUpdateMeta(activeConversation.id, { csatRating: star })
                            }
                            aria-label={`Rate ${star} stars`}
                            className="chrome-focus p-0.5"
                          >
                            <Star
                              className={`h-3 w-3 ${
                                (activeConversation.csatRating ?? 0) >= star
                                  ? 'fill-[#f1f5f9] text-[#f1f5f9]'
                                  : 'text-[#4b586e]'
                              }`}
                            />
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  {onUpdateStatus && (
                    <select
                      value={activeConversation.status}
                      onChange={(e) =>
                        onUpdateStatus(
                          activeConversation.id,
                          e.target.value as Conversation['status']
                        )
                      }
                      aria-label="Conversation status"
                      className="chrome-focus rounded-lg border border-white/10 bg-[#0b0e15] px-2.5 py-1 text-xs text-white"
                    >
                      <option value="Open">Open</option>
                      <option value="Follow-up">Follow-up</option>
                      <option value="Resolved">Resolved</option>
                    </select>
                  )}
                </div>
              </div>

              {/* Messages */}
              <div className="flex-1 min-h-0 space-y-4 overflow-y-auto px-6 py-5">
                {messagesLoading && activeConversation.messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-sm text-[#8d9bb2]">
                    Loading message history from Firestore...
                  </div>
                ) : activeConversation.messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-center text-sm text-[#7c8ba2]">
                    No messages recorded in this thread yet. Send a message below to persist it to Firestore.
                  </div>
                ) : null}
                <AnimatePresence initial={false}>
                  {activeConversation.messages.map((msg) => {
                    const isUser = msg.role === 'user';
                    const recalled = (msg.recalledMemoryIds ?? [])
                      .map((id) => memories.find((m) => m.id === id))
                      .filter((m): m is Memory => Boolean(m));
                    return (
                      <motion.div
                        key={msg.id}
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.2 }}
                        className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                      >
                        <div
                          className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                            isUser
                              ? 'border border-white/15 bg-white/[0.09] text-white'
                              : 'border border-white/[0.07] bg-[#0a0d14]/85 text-[#dce3ee]'
                          }`}
                        >
                          {msg.content}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[#76859b]">
                          <span>{isUser ? activeCustomer?.name ?? 'Customer' : 'MemoraCX'}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular">{msg.timestamp}</span>
                          {recalled.length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 text-[#b7c4d6]">
                                <Brain className="h-3 w-3" />
                                Recalled:{' '}
                                {recalled.map((rm, idx) => (
                                  <button
                                    key={rm.id}
                                    type="button"
                                    onClick={() => onJumpToMemory(rm.id)}
                                    className="chrome-focus underline decoration-white/25 underline-offset-2 hover:text-white"
                                  >
                                    {rm.title}
                                    {idx < recalled.length - 1 ? ', ' : ''}
                                  </button>
                                ))}
                              </span>
                            </>
                          )}
                          {(msg.citedKnowledgeIds ?? []).length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <button
                                type="button"
                                onClick={onJumpToKnowledge}
                                className="chrome-focus inline-flex items-center gap-1 text-[#cbd5e1] underline decoration-white/25 underline-offset-2 hover:text-white"
                              >
                                <BookOpen className="h-3 w-3" />
                                KB:{' '}
                                {(msg.citedKnowledgeIds ?? [])
                                  .map(
                                    (kid) =>
                                      knowledgeDocs.find((d) => d.id === kid)?.title ??
                                      'Document'
                                  )
                                  .join(', ')}
                              </button>
                            </>
                          )}
                        </div>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
                <div ref={endRef} />
              </div>

              {/* Selective Memory Extraction & Pipeline Trace */}
              {lastTrace && (
                <div className="border-t border-white/[0.06] bg-white/[0.02] px-5 py-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[#94a3b8]">
                    <span className="font-mono text-[11px] text-[#cbd5e1]">
                      {lastTrace.provider === 'groq-live' ? `Groq live · ${lastTrace.model}` : 'Local grounded preview'}
                      {' · '}
                      {lastTrace.recallSource === 'hindsight-live' ? 'Hindsight bank' : 'Firestore bank'}
                      {' · '}
                      <span className="tabular">{lastTrace.latencyMs}ms</span>
                    </span>
                    <span className="font-mono text-[10px] text-[#75849a] truncate max-w-[260px]">
                      {lastTrace.bankId}
                    </span>
                  </div>

                  {lastTrace.extraction.shouldRetain && lastTrace.extraction.memories.length > 0 ? (
                    <div className="mt-2 space-y-1.5">
                      <div className="text-[11px] text-[#a6b4c8]">
                        Memory triage: {lastTrace.extraction.reason}
                      </div>
                      <div className="flex flex-col gap-1.5">
                        {lastTrace.extraction.memories.map((cand, idx) => {
                          const key = `${activeConversation.id}-${cand.title}-${idx}`;
                          const alreadySaved = savedCandidateKeys.has(key);
                          return (
                            <div
                              key={key}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#080a0f]/80 px-3 py-2"
                            >
                              <div className="min-w-0 flex-1">
                                <span className="font-medium text-[#f1f5f9]">{cand.title}</span>
                                <span aria-hidden="true" className="mx-1.5 text-[#4b586e]">·</span>
                                <span className="text-[#8e9cb2]">{cand.category}</span>
                                <p className="truncate text-[11px] text-[#9aa8bd]">{cand.text}</p>
                              </div>
                              {onRetainExtractedMemory && (
                                <button
                                  type="button"
                                  disabled={alreadySaved}
                                  onClick={async () => {
                                    await onRetainExtractedMemory(activeConversation.customerId, cand);
                                    setSavedCandidateKeys((prev) => new Set(prev).add(key));
                                  }}
                                  className="chrome-focus shrink-0 rounded-md border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/[0.12] disabled:opacity-50"
                                >
                                  {alreadySaved ? 'Retained' : 'Retain memory'}
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <p className="mt-1.5 text-[11px] text-[#75849a]">
                      Temporary context only: {lastTrace.extraction.reason}
                    </p>
                  )}

                  {lastTrace.insufficientKnowledge && onUpdateMeta && !activeConversation.handoffRequested && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#fcd34d]/30 bg-[#fcd34d]/10 px-3 py-2 text-[11px] text-[#fde68a]">
                      <span>
                        Limited verified KB coverage for this query — consider transferring to a human specialist.
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateMeta(activeConversation.id, {
                            handoffRequested: true,
                            handoffAgent: 'Tier-2 Specialist',
                          })
                        }
                        className="chrome-focus rounded-md border border-[#fcd34d]/40 bg-[#fcd34d]/15 px-2.5 py-1 font-medium text-[#fef08a] hover:bg-[#fcd34d]/25 shrink-0"
                      >
                        Escalate now
                      </button>
                    </div>
                  )}

                  {(lastTrace.warnings ?? []).length > 0 && (
                    <p className="mt-1.5 text-[11px] text-[#fcd34d]">
                      {lastTrace.warnings?.[0]}
                    </p>
                  )}
                </div>
              )}

              {/* Composer */}
              <form
                onSubmit={handleSubmit}
                className="border-t border-white/[0.07] p-4"
              >
                <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-[#07090e]/90 px-3 py-2 focus-within:border-white/25">
                  <input
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    disabled={sending}
                    placeholder="Send a customer message to test isolated Hindsight recall + Groq..."
                    className="w-full bg-transparent text-sm text-white placeholder:text-[#66758c] focus:outline-none disabled:opacity-60"
                  />
                  <MagneticButton
                    type="submit"
                    variant="chrome"
                    disabled={sending}
                    className="px-3.5 py-2 text-xs"
                    strength={4}
                  >
                    <Send className="h-3.5 w-3.5" />
                    {sending ? 'Running...' : 'Send'}
                  </MagneticButton>
                </div>
                <p className="mt-2 px-1 text-[11px] text-[#707f95]">
                  Server-side pipeline — isolates customer bank <span className="font-mono">{activeCustomer?.bankId || `memoracx-customer-${activeConversation.customerId}`}</span>, queries Groq &amp; Knowledge Base, and triages durable facts.
                </p>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
