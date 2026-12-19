import { useEffect, useState } from 'react';
import {
  Brain,
  LogOut,
  MessageSquare,
  Plus,
  Send,
  Trash2,
} from 'lucide-react';
import { motion } from 'framer-motion';
import type {
  Conversation,
  Customer,
  Memory,
  MemoryCategory,
} from '../types/memoracx';
import { runAiSupportPipeline } from '../lib/aiClient';
import {
  appendConversationMessage,
  createConversation,
  createMemoryDoc,
  deleteMemoryDoc,
  listConversationMessages,
  listConversations,
  listMemories,
} from '../lib/firestoreService';
import { MagneticButton, TiltGlassCard } from './MotionPrimitives';

const CUSTOMER_DEFAULT_CONFIG = {
  groqModel: 'llama-3.3-70b-versatile' as const,
  temperature: 0.35,
  maxTokens: 1024,
  systemPrompt:
    'You are MemoraCX, a concise and helpful AI customer support assistant. Ground replies in the signed-in customer’s saved memories only.',
  recallTopK: 5,
  recallThreshold: 0.42,
  memoryEnabled: true,
};

interface CustomerPortalProps {
  profile: Customer;
  onSignOut: () => void;
  onBackToFrontpage: () => void;
  onToast: (msg: string) => void;
}

export function CustomerPortal({
  profile,
  onSignOut,
  onBackToFrontpage,
  onToast,
}: CustomerPortalProps) {
  const [tab, setTab] = useState<'support' | 'memories'>('support');
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string>('');
  const [memories, setMemories] = useState<Memory[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);

  // Memory form
  const [memTitle, setMemTitle] = useState('');
  const [memText, setMemText] = useState('');
  const [memCat, setMemCat] = useState<MemoryCategory>('Preference');

  useEffect(() => {
    let active = true;
    async function hydrate() {
      setLoading(true);
      try {
        const [convs, mems] = await Promise.all([
          listConversations(profile.id),
          listMemories(profile.id),
        ]);
        if (!active) return;
        setMemories(mems);
        setConversations(convs);
        if (convs[0]) {
          const msgs = await listConversationMessages(convs[0].id);
          if (!active) return;
          setConversations((prev) =>
            prev.map((c) => (c.id === convs[0].id ? { ...c, messages: msgs } : c))
          );
          setActiveConvId(convs[0].id);
        }
      } catch {
        // Structured error already logged by firestoreService
      } finally {
        if (active) setLoading(false);
      }
    }
    hydrate();
    return () => {
      active = false;
    };
  }, [profile.id]);

  const activeConv = conversations.find((c) => c.id === activeConvId) ?? null;

  const selectConversation = async (id: string) => {
    setActiveConvId(id);
    try {
      const msgs = await listConversationMessages(id);
      setConversations((prev) =>
        prev.map((c) => (c.id === id ? { ...c, messages: msgs } : c))
      );
    } catch {
      // handled
    }
  };

  const handleNewThread = async () => {
    try {
      const id = await createConversation({
        ownerId: profile.id,
        customerName: profile.name,
        customerEmail: profile.email,
        title: 'Support request',
      });
      const created: Conversation = {
        id,
        customerId: profile.id,
        customerName: profile.name,
        customerEmail: profile.email,
        title: 'Support request',
        channel: 'Web Chat',
        status: 'Open',
        updatedAt: Date.now(),
        updatedLabel: 'Now',
        messages: [],
      };
      setConversations((prev) => [created, ...prev]);
      setActiveConvId(id);
      onToast('Started new conversation');
    } catch {
      onToast('Could not create thread');
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim() || sending) return;
    setSending(true);
    try {
      let targetId = activeConvId;
      if (!targetId) {
        targetId = await createConversation({
          ownerId: profile.id,
          customerName: profile.name,
          customerEmail: profile.email,
          title: draft.trim().slice(0, 60),
        });
        setConversations((prev) => [
          {
            id: targetId,
            customerId: profile.id,
            customerName: profile.name,
            customerEmail: profile.email,
            title: draft.trim().slice(0, 60),
            channel: 'Web Chat',
            status: 'Open',
            updatedAt: Date.now(),
            updatedLabel: 'Now',
            messages: [],
          },
          ...prev,
        ]);
        setActiveConvId(targetId);
      }

      const content = draft.trim();
      await appendConversationMessage({
        conversationId: targetId,
        authorId: profile.id,
        role: 'user',
        content,
      });

      const currentHistory =
        conversations.find((c) => c.id === targetId)?.messages ?? [];
      const aiRes = await runAiSupportPipeline({
        customerId: profile.id,
        customerName: profile.name,
        message: content,
        history: currentHistory,
        memories,
        knowledgeMatches: [],
        config: CUSTOMER_DEFAULT_CONFIG,
        autoRetain: true,
      });

      await appendConversationMessage({
        conversationId: targetId,
        authorId: profile.id,
        role: 'assistant',
        content: aiRes.reply,
        recalledMemoryIds: aiRes.usedMemories.slice(0, 5).map((m) => m.memory.id),
      });

      // Selectively retain durable facts extracted by the backend
      if (aiRes.extraction.shouldRetain && aiRes.extraction.memories.length > 0) {
        for (const candidate of aiRes.extraction.memories) {
          const newMemId = await createMemoryDoc({
            customerId: profile.id,
            category: candidate.category,
            title: candidate.title,
            text: candidate.text,
            source: 'AI extracted · Support chat',
          });
          setMemories((prev) => [
            {
              id: newMemId,
              customerId: profile.id,
              bankId: profile.bankId,
              category: candidate.category,
              title: candidate.title,
              text: candidate.text,
              source: 'AI extracted · Support chat',
              updatedAt: 'Just now',
              pinned: false,
              recallCount: 0,
            },
            ...prev,
          ]);
        }
        onToast(
          `Saved ${aiRes.extraction.memories.length} new preference${aiRes.extraction.memories.length > 1 ? 's' : ''} to your bank`
        );
      }

      const updatedMsgs = await listConversationMessages(targetId);
      setConversations((prev) =>
        prev.map((c) => (c.id === targetId ? { ...c, messages: updatedMsgs } : c))
      );
      setDraft('');
    } catch {
      onToast('Message failed to send');
    } finally {
      setSending(false);
    }
  };

  const handleSaveMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memTitle.trim() || !memText.trim()) return;
    try {
      const id = await createMemoryDoc({
        customerId: profile.id,
        category: memCat,
        title: memTitle.trim(),
        text: memText.trim(),
        source: 'Customer portal',
      });
      setMemories((prev) => [
        {
          id,
          customerId: profile.id,
          bankId: profile.bankId,
          category: memCat,
          title: memTitle.trim(),
          text: memText.trim(),
          source: 'Customer portal',
          updatedAt: 'Just now',
          pinned: false,
          recallCount: 0,
        },
        ...prev,
      ]);
      setMemTitle('');
      setMemText('');
      onToast('Preference saved to your bank');
    } catch {
      onToast('Could not save preference');
    }
  };

  const handleDeleteMemory = async (id: string) => {
    try {
      await deleteMemoryDoc(id);
      setMemories((prev) => prev.filter((m) => m.id !== id));
      onToast('Preference removed');
    } catch {
      onToast('Could not remove preference');
    }
  };

  return (
    <div className="relative z-10 flex min-h-screen flex-col">
      {/* Simple Customer-Only Top Bar */}
      <header className="sticky top-0 z-20 border-b border-white/[0.06] bg-[#07090e]/75 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-[1160px] items-center justify-between gap-6 px-6">
          <button
            type="button"
            onClick={onBackToFrontpage}
            className="chrome-focus font-display text-[17px] font-semibold tracking-tight chrome-text whitespace-nowrap shrink-0"
          >
            MemoraCX
          </button>

          <div
            className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.07] bg-white/[0.02] p-0.5"
            role="tablist"
            aria-label="Customer portal sections"
          >
            {(
              [
                { id: 'support', label: 'Support', icon: MessageSquare },
                { id: 'memories', label: 'My Preferences', icon: Brain },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={`chrome-focus relative inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                    active ? 'text-[#07090d]' : 'text-[#8e9cb2] hover:text-white'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="custPortalTab"
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                      className="absolute inset-0 rounded-md chrome-surface"
                      aria-hidden="true"
                    />
                  )}
                  <Icon className="relative z-10 h-3.5 w-3.5" />
                  <span className="relative z-10">{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden text-xs text-[#8d9bb2] sm:inline truncate max-w-[180px]">
              {profile.email}
            </span>
            <button
              type="button"
              onClick={onSignOut}
              className="chrome-focus inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] px-3 py-1.5 text-xs font-medium text-[#cbd5e1] hover:bg-white/[0.06] hover:text-white whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1160px] flex-1 px-6 py-8">
        <div className="mb-6">
          <h1 className="font-display text-2xl font-semibold tracking-tight chrome-text">
            {tab === 'support' ? 'My support conversations' : 'My saved preferences'}
          </h1>
          <p className="mt-1 text-sm text-[#8d9bb2]">
            Signed in as customer · Memory bank{' '}
            <span className="font-mono text-xs text-[#a4b2c6]">{profile.bankId}</span>
          </p>
        </div>

        {loading ? (
          <div className="glass-panel rounded-2xl p-10 text-center text-sm text-[#8d9bb2]">
            Loading your private account workspace...
          </div>
        ) : tab === 'support' ? (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:h-[560px]">
            <div className="glass-panel rim-highlight flex min-h-0 flex-col rounded-2xl p-4 lg:col-span-4">
              <MagneticButton
                variant="chrome"
                onClick={handleNewThread}
                className="w-full rounded-lg py-2 text-xs"
              >
                <Plus className="h-3.5 w-3.5" />
                New conversation
              </MagneticButton>
              <div className="mt-3 flex-1 space-y-1 overflow-y-auto">
                {conversations.length === 0 ? (
                  <p className="py-10 text-center text-xs text-[#7c8ba2]">
                    No conversations yet. Start one above.
                  </p>
                ) : (
                  conversations.map((conv) => (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => selectConversation(conv.id)}
                      className={`chrome-focus w-full rounded-lg border px-3 py-2.5 text-left transition-colors ${
                        conv.id === activeConvId
                          ? 'border-white/15 chrome-surface-dark text-white'
                          : 'border-transparent text-[#a3b0c4] hover:bg-white/[0.04]'
                      }`}
                    >
                      <div className="truncate text-sm font-medium">{conv.title}</div>
                      <div className="mt-0.5 text-xs text-[#75849a]">
                        {conv.status} · {conv.updatedLabel}
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>

            <div className="glass-panel rim-highlight flex min-h-0 flex-col rounded-2xl lg:col-span-8">
              <div className="flex-1 min-h-0 space-y-3 overflow-y-auto p-5">
                {!activeConv || activeConv.messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-sm text-[#8493a9]">
                    Ask a question below to begin your private support chat.
                  </div>
                ) : (
                  activeConv.messages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex flex-col ${
                        m.role === 'user' ? 'items-end' : 'items-start'
                      }`}
                    >
                      <div
                        className={`max-w-[82%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                          m.role === 'user'
                            ? 'border border-white/15 bg-white/[0.09] text-white'
                            : 'border border-white/[0.07] bg-[#0a0d14]/85 text-[#dce3ee]'
                        }`}
                      >
                        {m.content}
                      </div>
                      <span className="mt-1 font-mono text-[10px] text-[#75849a]">
                        {m.role === 'user' ? 'You' : 'MemoraCX'} · {m.timestamp}
                      </span>
                    </div>
                  ))
                )}
              </div>

              <form onSubmit={handleSend} className="border-t border-white/[0.07] p-4">
                <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-[#07090e]/90 px-3 py-2">
                  <input
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="Ask support a question..."
                    className="w-full bg-transparent text-sm text-white placeholder:text-[#66758c] focus:outline-none"
                  />
                  <MagneticButton
                    type="submit"
                    variant="chrome"
                    disabled={sending}
                    className="rounded-lg px-3 py-1.5 text-xs"
                  >
                    <Send className="h-3.5 w-3.5" />
                    Send
                  </MagneticButton>
                </div>
              </form>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            <form
              onSubmit={handleSaveMemory}
              className="glass-panel rim-highlight rounded-2xl p-5 grid grid-cols-1 gap-3 md:grid-cols-12"
            >
              <select
                value={memCat}
                onChange={(e) => setMemCat(e.target.value as MemoryCategory)}
                className="chrome-focus rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white md:col-span-2"
              >
                <option value="Preference">Preference</option>
                <option value="Order">Order</option>
                <option value="Issue">Issue</option>
                <option value="Interaction">Interaction</option>
              </select>
              <input
                required
                value={memTitle}
                onChange={(e) => setMemTitle(e.target.value)}
                placeholder="Short title"
                className="chrome-focus rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white placeholder:text-[#68768c] md:col-span-3"
              />
              <input
                required
                value={memText}
                onChange={(e) => setMemText(e.target.value)}
                placeholder="Preference or account detail to remember..."
                className="chrome-focus rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white placeholder:text-[#68768c] md:col-span-5"
              />
              <MagneticButton
                type="submit"
                variant="chrome"
                className="rounded-lg md:col-span-2"
              >
                Save
              </MagneticButton>
            </form>

            {memories.length === 0 ? (
              <div className="glass-panel rounded-2xl p-10 text-center text-sm text-[#8493a9]">
                You haven’t saved any preferences yet.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {memories.map((mem) => (
                  <TiltGlassCard key={mem.id} className="p-5" maxTilt={2.5}>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="text-xs text-[#8493a9]">{mem.category}</span>
                        <h3 className="mt-1 font-display text-base font-semibold text-white">
                          {mem.title}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteMemory(mem.id)}
                        aria-label={`Delete ${mem.title}`}
                        className="chrome-focus rounded-lg p-1.5 text-[#75849a] hover:bg-white/[0.06] hover:text-[#fca5a5]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="mt-2 text-sm leading-relaxed text-[#9aa8bd]">
                      {mem.text}
                    </p>
                  </TiltGlassCard>
                ))}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
