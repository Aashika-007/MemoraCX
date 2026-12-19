import { useMemo, useState } from 'react';
import {
  Check,
  GripVertical,
  Pencil,
  Pin,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import type { Customer, Memory, MemoryCategory } from '../types/memoracx';
import type { MemoryActivityEntry } from '../lib/memoryEngine';
import { MagneticButton, TiltGlassCard } from './MotionPrimitives';

interface MemoryCenterProps {
  memories: Memory[];
  customers: Customer[];
  activityLog: MemoryActivityEntry[];
  focusedMemoryId?: string;
  onAddMemory: (input: {
    customerId: string;
    category: MemoryCategory;
    title: string;
    text: string;
    source: string;
  }) => void;
  onUpdateMemory: (
    id: string,
    updates: {
      category: MemoryCategory;
      title: string;
      text: string;
      source: string;
    }
  ) => void;
  onTogglePin: (id: string) => void;
  onDeleteMemory: (id: string) => void;
  onReorderMemories: (next: Memory[]) => void;
}

const CATEGORIES: Array<'All' | MemoryCategory> = [
  'All',
  'Preference',
  'Order',
  'Issue',
  'Interaction',
];

export function MemoryCenter({
  memories,
  customers,
  activityLog,
  focusedMemoryId,
  onAddMemory,
  onUpdateMemory,
  onTogglePin,
  onDeleteMemory,
  onReorderMemories,
}: MemoryCenterProps) {
  const prefersReduced = useReducedMotion();
  const [viewTab, setViewTab] = useState<'memories' | 'activity'>('memories');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'All' | MemoryCategory>('All');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('all');
  const [composerOpen, setComposerOpen] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  // Add composer state
  const [draftCustomerId, setDraftCustomerId] = useState(
    customers[0]?.id ?? 'demo-customer-001'
  );
  const [draftCategory, setDraftCategory] = useState<MemoryCategory>('Preference');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftText, setDraftText] = useState('');
  const [draftSource, setDraftSource] = useState('Web Chat · Support desk');

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editText, setEditText] = useState('');
  const [editCategory, setEditCategory] = useState<MemoryCategory>('Preference');
  const [editSource, setEditSource] = useState('');

  const activeCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId),
    [customers, selectedCustomerId]
  );

  const bankStats = useMemo(() => {
    const scope =
      selectedCustomerId === 'all'
        ? memories
        : memories.filter((m) => m.customerId === selectedCustomerId);
    const byCat: Record<MemoryCategory, number> = {
      Preference: 0,
      Order: 0,
      Issue: 0,
      Interaction: 0,
    };
    for (const m of scope) byCat[m.category] += 1;
    return {
      total: scope.length,
      pinned: scope.filter((m) => m.pinned).length,
      recalls: scope.reduce((s, m) => s + m.recallCount, 0),
      byCat,
    };
  }, [memories, selectedCustomerId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return memories
      .filter((m) => {
        if (selectedCustomerId !== 'all' && m.customerId !== selectedCustomerId) {
          return false;
        }
        if (category !== 'All' && m.category !== category) {
          return false;
        }
        if (!q) return true;
        return (
          m.title.toLowerCase().includes(q) ||
          m.text.toLowerCase().includes(q) ||
          m.source.toLowerCase().includes(q) ||
          m.category.toLowerCase().includes(q) ||
          (m.bankId || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }, [memories, search, category, selectedCustomerId]);

  const visibleActivity = useMemo(() => {
    if (selectedCustomerId === 'all') return activityLog;
    return activityLog.filter((e) => e.customerId === selectedCustomerId);
  }, [activityLog, selectedCustomerId]);

  const moveMemory = (sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    const fromIdx = memories.findIndex((m) => m.id === sourceId);
    const toIdx = memories.findIndex((m) => m.id === targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...memories];
    const [item] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, item);
    onReorderMemories(next);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftTitle.trim() || !draftText.trim()) return;
    onAddMemory({
      customerId: selectedCustomerId !== 'all' ? selectedCustomerId : draftCustomerId,
      category: draftCategory,
      title: draftTitle.trim(),
      text: draftText.trim(),
      source: draftSource.trim() || 'Manual entry',
    });
    setDraftTitle('');
    setDraftText('');
    setComposerOpen(false);
  };

  const startEdit = (mem: Memory) => {
    setEditingId(mem.id);
    setEditTitle(mem.title);
    setEditText(mem.text);
    setEditCategory(mem.category);
    setEditSource(mem.source);
  };

  const commitEdit = () => {
    if (!editingId || !editTitle.trim() || !editText.trim()) return;
    onUpdateMemory(editingId, {
      category: editCategory,
      title: editTitle.trim(),
      text: editText.trim(),
      source: editSource.trim() || 'Support desk',
    });
    setEditingId(null);
  };

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight chrome-text sm:text-[28px]">
            Memory Center
          </h1>
          <p className="mt-1 text-sm text-[#8d9bb2]">
            {bankStats.total} memories · {bankStats.pinned} pinned · {bankStats.recalls} retrievals
          </p>
        </div>

        <div className="flex items-center gap-3 self-start sm:self-auto">
          <div
            className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.07] bg-white/[0.02] p-0.5"
            role="tablist"
            aria-label="Memory center view"
          >
            {(
              [
                { id: 'memories', label: 'Memories' },
                { id: 'activity', label: 'Activity log' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={viewTab === t.id}
                onClick={() => setViewTab(t.id)}
                className={`chrome-focus relative rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                  viewTab === t.id ? 'text-[#07090d]' : 'text-[#8e9cb2] hover:text-white'
                }`}
              >
                {viewTab === t.id && (
                  <motion.span
                    layoutId="memViewTab"
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    className="absolute inset-0 rounded-md chrome-surface"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10">{t.label}</span>
              </button>
            ))}
          </div>

          <MagneticButton
            variant="chrome"
            onClick={() => setComposerOpen(true)}
            className="rounded-lg"
          >
            <Plus className="h-4 w-4" />
            Add memory
          </MagneticButton>
        </div>
      </div>

      {/* Single-Row Toolbar */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-1 flex-col gap-2.5 sm:flex-row sm:items-center">
          <div className="relative flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#738299]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search memories or bank ID..."
              className="chrome-focus glass-panel w-full rounded-lg py-2 pl-9 pr-3 text-sm text-white placeholder:text-[#68768c]"
            />
          </div>

          <select
            value={selectedCustomerId}
            onChange={(e) => setSelectedCustomerId(e.target.value)}
            aria-label="Filter by isolated customer bank"
            className="chrome-focus rounded-lg border border-white/[0.09] bg-[#0b0e15] px-3 py-2 text-xs font-medium text-[#dce3ee] hover:border-white/20"
          >
            <option value="all">All isolated banks ({customers.length})</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.company}
              </option>
            ))}
          </select>
        </div>

        {viewTab === 'memories' && (
          <div
            className="inline-flex items-center gap-0.5 overflow-x-auto rounded-lg border border-white/[0.07] bg-white/[0.02] p-0.5"
            role="tablist"
            aria-label="Filter memory category"
          >
            {CATEGORIES.map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategory(cat)}
                  className={`chrome-focus relative rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active ? 'text-[#07090d]' : 'text-[#8e9cb2] hover:text-white'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="memoryCatActive"
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                      className="absolute inset-0 rounded-md chrome-surface"
                      aria-hidden="true"
                    />
                  )}
                  <span className="relative z-10">{cat}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Customer-Specific Isolated Memory Profile Card */}
      {activeCustomer && (
        <TiltGlassCard className="p-5" maxTilt={1.4}>
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#8d9cb2]">
                <span className="text-[#f1f5f9] font-medium">{activeCustomer.name}</span>
                <span aria-hidden="true">·</span>
                <span>{activeCustomer.company}</span>
                <span aria-hidden="true">·</span>
                <span>{activeCustomer.email}</span>
              </div>
              <p className="mt-1.5 font-mono text-xs text-[#a4b2c6] break-all">
                Isolated bank: {activeCustomer.bankId}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-6 font-mono text-xs tabular">
              {(['Preference', 'Order', 'Issue', 'Interaction'] as MemoryCategory[]).map(
                (cat) => (
                  <div key={cat}>
                    <div className="font-sans text-[11px] text-[#75849a]">{cat}</div>
                    <div className="text-sm font-semibold text-[#e6ecf5]">
                      {bankStats.byCat[cat]}
                    </div>
                  </div>
                )
              )}
            </div>
          </div>
        </TiltGlassCard>
      )}

      {/* Add Memory Panel */}
      <AnimatePresence>
        {composerOpen && (
          <motion.form
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ type: 'spring', stiffness: 360, damping: 30 }}
            onSubmit={handleSubmit}
            className="glass-panel-elevated rim-highlight rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-white">
                Store customer memory
              </h2>
              <button
                type="button"
                onClick={() => setComposerOpen(false)}
                aria-label="Close form"
                className="chrome-focus rounded-lg p-1.5 text-[#8d9cb2] hover:bg-white/[0.06] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <label className="space-y-1.5 text-xs text-[#9aa8bd]">
                <span>Customer bank</span>
                <select
                  value={selectedCustomerId !== 'all' ? selectedCustomerId : draftCustomerId}
                  onChange={(e) => setDraftCustomerId(e.target.value)}
                  disabled={selectedCustomerId !== 'all'}
                  className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white disabled:opacity-70"
                >
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.company})
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1.5 text-xs text-[#9aa8bd]">
                <span>Category</span>
                <select
                  value={draftCategory}
                  onChange={(e) => setDraftCategory(e.target.value as MemoryCategory)}
                  className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white"
                >
                  <option value="Preference">Preference</option>
                  <option value="Order">Order</option>
                  <option value="Issue">Issue</option>
                  <option value="Interaction">Interaction</option>
                </select>
              </label>

              <label className="space-y-1.5 text-xs text-[#9aa8bd]">
                <span>Source</span>
                <input
                  value={draftSource}
                  onChange={(e) => setDraftSource(e.target.value)}
                  placeholder="Web Chat · Billing thread"
                  className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white placeholder:text-[#66758c]"
                />
              </label>
            </div>

            <label className="block space-y-1.5 text-xs text-[#9aa8bd]">
              <span>Title</span>
              <input
                required
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="e.g. Prefers Friday maintenance windows"
                className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white placeholder:text-[#66758c]"
              />
            </label>

            <label className="block space-y-1.5 text-xs text-[#9aa8bd]">
              <span>Detail</span>
              <textarea
                required
                rows={3}
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                placeholder="Record durable facts future AI replies should recall..."
                className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white placeholder:text-[#66758c]"
              />
            </label>

            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setComposerOpen(false)}
                className="chrome-focus rounded-lg px-4 py-2 text-sm text-[#9aa8bd] hover:text-white"
              >
                Cancel
              </button>
              <MagneticButton type="submit" variant="chrome" className="rounded-lg">
                Save memory
              </MagneticButton>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      {/* Main Content: Memories Grid vs Activity Log */}
      {viewTab === 'activity' ? (
        <TiltGlassCard className="p-6" interactive={false}>
          <div className="mb-4 flex items-center justify-between border-b border-white/[0.06] pb-3">
            <h2 className="font-display text-base font-semibold text-white">
              Creation &amp; retrieval activity
            </h2>
            <span className="font-mono text-xs text-[#7c8ba2] tabular">
              {visibleActivity.length} events
            </span>
          </div>

          {visibleActivity.length === 0 ? (
            <p className="py-10 text-center text-sm text-[#7c8ba2]">
              No memory events recorded yet. Run a query in AI &amp; System → AI Playground to generate retrieval traces.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.05]">
              {visibleActivity.map((ev) => (
                <div
                  key={ev.id}
                  className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="capitalize font-medium text-[#e6ecf5]">
                        {ev.type}
                      </span>
                      <span aria-hidden="true" className="text-[#4a566b]">·</span>
                      <span className="text-[#b2bccb]">{ev.memoryTitle}</span>
                      <span aria-hidden="true" className="text-[#4a566b]">·</span>
                      <span className="text-[#7c8ba2]">{ev.customerName}</span>
                      {typeof ev.score === 'number' && (
                        <>
                          <span aria-hidden="true" className="text-[#4a566b]">·</span>
                          <span className="font-mono text-[#dce3ee] tabular">
                            score {ev.score.toFixed(2)}
                          </span>
                        </>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-[#8896ab]">{ev.detail}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono text-[11px] text-[#75849a] tabular">
                      {ev.timestamp}
                    </div>
                    <div className="font-mono text-[10px] text-[#5e6c82] truncate max-w-[200px]">
                      {ev.bankId}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </TiltGlassCard>
      ) : filtered.length === 0 ? (
        <TiltGlassCard className="p-12 text-center" interactive={false}>
          <h3 className="font-display text-lg font-semibold text-[#e6ecf5]">
            No matching memories
          </h3>
          <p className="mt-2 text-sm text-[#8a99b0]">
            Adjust your filter or store a new memory record for this customer bank.
          </p>
        </TiltGlassCard>
      ) : (
        <motion.div layout className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <AnimatePresence mode="popLayout">
            {filtered.map((mem, idx) => {
              const customer = customers.find((c) => c.id === mem.customerId);
              const isHighlighted = focusedMemoryId === mem.id;
              const isDropTarget = dragOverId === mem.id && dragId !== mem.id;
              const isEditing = editingId === mem.id;

              return (
                <motion.div
                  key={mem.id}
                  layout
                  initial={prefersReduced ? false : { opacity: 0, y: 12 }}
                  animate={{ opacity: dragId === mem.id ? 0.5 : 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96 }}
                  transition={{
                    layout: { type: 'spring', stiffness: 320, damping: 30 },
                    delay: prefersReduced ? 0 : idx * 0.02,
                  }}
                  draggable={!isEditing}
                  onDragStart={() => setDragId(mem.id)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (dragOverId !== mem.id) setDragOverId(mem.id);
                  }}
                  onDragLeave={() => {
                    if (dragOverId === mem.id) setDragOverId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragId) moveMemory(dragId, mem.id);
                    setDragId(null);
                    setDragOverId(null);
                  }}
                  onDragEnd={() => {
                    setDragId(null);
                    setDragOverId(null);
                  }}
                  className={
                    isHighlighted || isDropTarget
                      ? 'rounded-2xl ring-1 ring-[#dce3ee]/55'
                      : ''
                  }
                >
                  <TiltGlassCard
                    elevated={mem.pinned || isHighlighted}
                    className="group flex h-full flex-col justify-between p-5"
                    maxTilt={isEditing ? 0 : 2.8}
                  >
                    {isEditing ? (
                      <div className="space-y-3">
                        <div className="grid grid-cols-2 gap-2">
                          <select
                            value={editCategory}
                            onChange={(e) => setEditCategory(e.target.value as MemoryCategory)}
                            className="chrome-focus rounded-lg border border-white/10 bg-[#0b0e15] px-2.5 py-1.5 text-xs text-white"
                          >
                            <option value="Preference">Preference</option>
                            <option value="Order">Order</option>
                            <option value="Issue">Issue</option>
                            <option value="Interaction">Interaction</option>
                          </select>
                          <input
                            value={editSource}
                            onChange={(e) => setEditSource(e.target.value)}
                            className="chrome-focus rounded-lg border border-white/10 bg-[#0b0e15] px-2.5 py-1.5 text-xs text-white"
                          />
                        </div>
                        <input
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          className="chrome-focus w-full rounded-lg border border-white/15 bg-[#0b0e15] px-3 py-1.5 text-sm font-medium text-white"
                        />
                        <textarea
                          rows={3}
                          value={editText}
                          onChange={(e) => setEditText(e.target.value)}
                          className="chrome-focus w-full rounded-lg border border-white/15 bg-[#0b0e15] px-3 py-1.5 text-sm text-[#dce3ee]"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="chrome-focus rounded-lg px-2.5 py-1 text-xs text-[#94a3b8] hover:text-white"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={commitEdit}
                            className="chrome-focus chrome-surface inline-flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-medium"
                          >
                            <Check className="h-3 w-3" />
                            Save
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div>
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2 text-xs text-[#8896ab]">
                                <span className="text-[#dce3ee]">{mem.category}</span>
                                <span aria-hidden="true">·</span>
                                <span>{customer?.name ?? 'Account'}</span>
                                {mem.pinned && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-[#f1f5f9]">Pinned</span>
                                  </>
                                )}
                              </div>
                              <h3 className="mt-2 font-display text-[16px] font-semibold text-[#f1f5f9]">
                                {mem.title}
                              </h3>
                            </div>

                            <div className="flex items-center gap-0.5 text-[#738299] shrink-0">
                              <button
                                type="button"
                                onClick={() => startEdit(mem)}
                                aria-label={`Edit ${mem.title}`}
                                className="chrome-focus rounded-lg p-1.5 transition-colors hover:bg-white/[0.06] hover:text-white"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onTogglePin(mem.id)}
                                aria-label={mem.pinned ? 'Unpin memory' : 'Pin memory'}
                                className={`chrome-focus rounded-lg p-1.5 transition-colors hover:bg-white/[0.06] hover:text-white ${
                                  mem.pinned ? 'text-[#f1f5f9]' : ''
                                }`}
                              >
                                <Pin className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDeleteMemory(mem.id)}
                                aria-label={`Delete ${mem.title}`}
                                className="chrome-focus rounded-lg p-1.5 transition-colors hover:bg-white/[0.06] hover:text-[#fca5a5]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                              <span
                                className="cursor-grab p-1 text-[#5c6a80] group-hover:text-[#a8b5c8] active:cursor-grabbing"
                                aria-hidden="true"
                              >
                                <GripVertical className="h-3.5 w-3.5" />
                              </span>
                            </div>
                          </div>

                          <p className="mt-2.5 text-sm leading-relaxed text-[#a8b5c8]">
                            {mem.text}
                          </p>
                        </div>

                        <div className="mt-4 flex items-center justify-between gap-3 border-t border-white/[0.06] pt-3 text-xs text-[#79889e]">
                          <span className="truncate font-mono text-[11px]">
                            {mem.bankId || `memoracx-customer-${mem.customerId}`}
                          </span>
                          <span className="font-mono tabular whitespace-nowrap shrink-0">
                            {mem.recallCount} recalls · {mem.updatedAt}
                          </span>
                        </div>
                      </>
                    )}
                  </TiltGlassCard>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </motion.div>
      )}
    </div>
  );
}
