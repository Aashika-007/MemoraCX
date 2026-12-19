import { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  ArrowUpRight,
  Check,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import type { MemoryActivityEntry } from '../lib/memoryEngine';
import type {
  Conversation,
  Customer,
  CustomerStatus,
  Memory,
  MemoryCategory,
} from '../types/memoracx';
import { MagneticButton, TiltGlassCard } from './MotionPrimitives';

interface CustomersViewProps {
  customers: Customer[];
  memories: Memory[];
  conversations: Conversation[];
  activityLog?: MemoryActivityEntry[];
  initialCustomerId?: string;
  onAddCustomer: (input: {
    name: string;
    email: string;
    company: string;
    plan: 'Starter' | 'Growth' | 'Enterprise';
    status: CustomerStatus;
  }) => void;
  onUpdateCustomerStatus?: (customerId: string, status: CustomerStatus) => void;
  onUpdateMemory?: (
    id: string,
    updates: {
      category: MemoryCategory;
      title: string;
      text: string;
      source: string;
    }
  ) => void;
  onDeleteMemory?: (id: string) => void;
  onOpenMemoryBank: (memoryId?: string) => void;
  onOpenConversation: (conversationId: string) => void;
}

type SortKey = 'name' | 'resolvedCount' | 'status';

export function CustomersView({
  customers,
  memories,
  conversations,
  activityLog = [],
  initialCustomerId,
  onAddCustomer,
  onUpdateCustomerStatus,
  onUpdateMemory,
  onDeleteMemory,
  onOpenMemoryBank,
  onOpenConversation,
}: CustomersViewProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | CustomerStatus>('All');
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [selectedId, setSelectedId] = useState<string | null>(initialCustomerId || null);
  const [adding, setAdding] = useState(false);
  const [memSearch, setMemSearch] = useState('');
  const [editingMemId, setEditingMemId] = useState<string | null>(null);
  const [editMemTitle, setEditMemTitle] = useState('');
  const [editMemText, setEditMemText] = useState('');
  const [editMemCat, setEditMemCat] = useState<MemoryCategory>('Preference');
  const [editMemSource, setEditMemSource] = useState('');

  // Add customer draft
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [plan, setPlan] = useState<'Starter' | 'Growth' | 'Enterprise'>('Growth');
  const [status, setStatus] = useState<CustomerStatus>('Active');

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'resolvedCount' ? 'desc' : 'asc');
    }
  };

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...customers]
      .filter((c) => {
        if (statusFilter !== 'All' && c.status !== statusFilter) return false;
        if (!q) return true;
        return (
          c.name.toLowerCase().includes(q) ||
          c.email.toLowerCase().includes(q) ||
          c.company.toLowerCase().includes(q) ||
          c.bankId.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const mult = sortDir === 'asc' ? 1 : -1;
        if (sortKey === 'resolvedCount') {
          return (a.resolvedCount - b.resolvedCount) * mult;
        }
        return a[sortKey].localeCompare(b[sortKey]) * mult;
      });
  }, [customers, search, statusFilter, sortKey, sortDir]);

  const selectedCustomer = customers.find((c) => c.id === selectedId) ?? null;
  const selectedMemories = selectedCustomer
    ? memories
        .filter((m) => m.customerId === selectedCustomer.id)
        .filter((m) => {
          const q = memSearch.trim().toLowerCase();
          if (!q) return true;
          return (
            m.title.toLowerCase().includes(q) ||
            m.text.toLowerCase().includes(q) ||
            m.category.toLowerCase().includes(q) ||
            m.source.toLowerCase().includes(q)
          );
        })
    : [];
  const selectedThreads = selectedCustomer
    ? conversations.filter((c) => c.customerId === selectedCustomer.id)
    : [];
  const selectedActivity = selectedCustomer
    ? activityLog.filter((a) => a.customerId === selectedCustomer.id).slice(0, 8)
    : [];

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !email.trim()) return;
    onAddCustomer({
      name: name.trim(),
      email: email.trim(),
      company: company.trim() || 'Independent',
      plan,
      status,
    });
    setName('');
    setEmail('');
    setCompany('');
    setAdding(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight chrome-text sm:text-[28px]">
            Customers
          </h1>
          <p className="mt-1 text-sm text-[#8d9bb2]">
            {customers.length} accounts · click any row to inspect stored context.
          </p>
        </div>

        <MagneticButton variant="chrome" onClick={() => setAdding(true)} className="rounded-lg self-start sm:self-auto">
          <Plus className="h-4 w-4" />
          Add customer
        </MagneticButton>
      </div>

      {/* Add Customer Drawer */}
      <AnimatePresence>
        {adding && (
          <motion.form
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            onSubmit={handleAdd}
            className="glass-panel-elevated rim-highlight rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-white">
                Register demo customer
              </h2>
              <button
                type="button"
                onClick={() => setAdding(false)}
                aria-label="Close form"
                className="chrome-focus rounded-lg p-1.5 text-[#8d9cb2] hover:bg-white/[0.06] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Full name"
                className="chrome-focus rounded-xl border border-white/10 bg-[#0b0e15] px-3.5 py-2.5 text-sm text-white placeholder:text-[#66758c]"
              />
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email address"
                className="chrome-focus rounded-xl border border-white/10 bg-[#0b0e15] px-3.5 py-2.5 text-sm text-white placeholder:text-[#66758c]"
              />
              <input
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                placeholder="Company"
                className="chrome-focus rounded-xl border border-white/10 bg-[#0b0e15] px-3.5 py-2.5 text-sm text-white placeholder:text-[#66758c]"
              />
              <div className="flex gap-2">
                <select
                  value={plan}
                  onChange={(e) =>
                    setPlan(e.target.value as 'Starter' | 'Growth' | 'Enterprise')
                  }
                  className="chrome-focus flex-1 rounded-xl border border-white/10 bg-[#0b0e15] px-3 py-2.5 text-sm text-white"
                >
                  <option value="Starter">Starter</option>
                  <option value="Growth">Growth</option>
                  <option value="Enterprise">Enterprise</option>
                </select>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as CustomerStatus)}
                  className="chrome-focus flex-1 rounded-xl border border-white/10 bg-[#0b0e15] px-3 py-2.5 text-sm text-white"
                >
                  <option value="Active">Active</option>
                  <option value="Pending">Pending</option>
                  <option value="Suspended">Suspended</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setAdding(false)}
                className="chrome-focus rounded-xl px-4 py-2 text-sm text-[#9aa8bd] hover:text-white"
              >
                Cancel
              </button>
              <MagneticButton type="submit" variant="chrome">
                Create account
              </MagneticButton>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      {/* Search & Status Tabs */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#738299]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search customers..."
            className="chrome-focus glass-panel w-full rounded-lg py-2 pl-9 pr-3 text-sm text-white placeholder:text-[#6f7e94]"
          />
        </div>

        <div
          className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.07] bg-white/[0.02] p-0.5"
          role="tablist"
          aria-label="Filter customer status"
        >
          {(['All', 'Active', 'Pending', 'Suspended'] as const).map((tab) => {
            const active = statusFilter === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(tab)}
                className={`chrome-focus relative rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'text-[#07090d]' : 'text-[#8e9cb2] hover:text-white'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="custStatusActive"
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    className="absolute inset-0 rounded-md chrome-surface"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10">{tab}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* High-Density Glass Table */}
      <TiltGlassCard className="overflow-hidden" interactive={false}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[700px] text-left text-sm">
            <thead>
              <tr className="border-b border-white/[0.08] text-xs font-medium text-[#8b99af]">
                <th className="px-5 py-3.5">
                  <button
                    type="button"
                    onClick={() => toggleSort('name')}
                    className="chrome-focus inline-flex items-center gap-1.5 hover:text-white"
                  >
                    Customer
                    <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="px-5 py-3.5">Email</th>
                <th className="px-5 py-3.5">Plan</th>
                <th className="px-5 py-3.5">
                  <button
                    type="button"
                    onClick={() => toggleSort('status')}
                    className="chrome-focus inline-flex items-center gap-1.5 hover:text-white"
                  >
                    Status
                    <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="px-5 py-3.5 text-right">Memories</th>
                <th className="px-5 py-3.5 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('resolvedCount')}
                    className="chrome-focus inline-flex items-center gap-1.5 hover:text-white"
                  >
                    Resolved
                    <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-12 text-center text-sm text-[#8493a9]">
                    No customer records match this filter.
                  </td>
                </tr>
              ) : (
                rows.map((cust) => {
                  const memCount = memories.filter((m) => m.customerId === cust.id).length;
                  const isSelected = selectedId === cust.id;
                  return (
                    <tr
                      key={cust.id}
                      onClick={() => setSelectedId(cust.id)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-white/[0.06]'
                          : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-[#f1f5f9]">{cust.name}</div>
                        <div className="text-xs text-[#7d8ca3]">{cust.company}</div>
                      </td>
                      <td className="px-5 py-3.5 text-[#a4b2c6]">{cust.email}</td>
                      <td className="px-5 py-3.5 text-[#b2bccb]">{cust.plan}</td>
                      <td className="px-5 py-3.5 text-xs">
                        <span
                          className={
                            cust.status === 'Active'
                              ? 'text-[#dce3ee]'
                              : 'text-[#9aa8bd]'
                          }
                        >
                          {cust.status}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono text-[#cbd5e1] tabular">
                        {memCount}
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono text-[#e8edf5] tabular">
                        {cust.resolvedCount}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </TiltGlassCard>

      {/* Customer Dossier Drawer */}
      <AnimatePresence>
        {selectedCustomer && (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ type: 'spring', stiffness: 320, damping: 28 }}
            className="glass-panel-elevated rim-highlight rounded-2xl p-6"
          >
            <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] pb-4">
              <div>
                <h2 className="font-display text-xl font-semibold text-white">
                  {selectedCustomer.name}
                </h2>
                <p className="mt-1 text-xs text-[#8b99af]">
                  {selectedCustomer.company} · {selectedCustomer.email} · Joined{' '}
                  {selectedCustomer.joinedAt}
                </p>
                <p className="mt-2 font-mono text-xs text-[#a4b2c6] break-all">
                  Bank: {selectedCustomer.bankId}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {onUpdateCustomerStatus && (
                  <select
                    value={selectedCustomer.status}
                    onChange={(e) =>
                      onUpdateCustomerStatus(
                        selectedCustomer.id,
                        e.target.value as CustomerStatus
                      )
                    }
                    aria-label="Update customer status"
                    className="chrome-focus rounded-lg border border-white/10 bg-[#0b0e15] px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="Active">Active</option>
                    <option value="Pending">Pending</option>
                    <option value="Suspended">Suspended</option>
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  aria-label="Close customer profile"
                  className="chrome-focus rounded-lg p-1.5 text-[#8d9cb2] hover:bg-white/[0.06] hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="lg:col-span-7 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#e6ecf5]">
                    Stored memories ({selectedMemories.length})
                  </h3>
                  <div className="relative w-full sm:w-56">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#738299]" />
                    <input
                      value={memSearch}
                      onChange={(e) => setMemSearch(e.target.value)}
                      placeholder="Filter customer memories..."
                      className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] py-1.5 pl-8 pr-2.5 text-xs text-white placeholder:text-[#66758c]"
                    />
                  </div>
                </div>
                <div className="space-y-2.5">
                  {selectedMemories.length === 0 ? (
                    <p className="text-xs text-[#7c8ba2]">
                      No memories match this customer filter yet.
                    </p>
                  ) : (
                    selectedMemories.map((m) => {
                      const isEditing = editingMemId === m.id;
                      const createdLabel = m.createdAtMs
                        ? new Date(m.createdAtMs).toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                          })
                        : m.updatedAt;
                      return (
                        <div
                          key={m.id}
                          className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3.5"
                        >
                          {isEditing ? (
                            <div className="space-y-2">
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                                <input
                                  value={editMemTitle}
                                  onChange={(e) => setEditMemTitle(e.target.value)}
                                  className="chrome-focus rounded-lg border border-white/15 bg-[#080a0f] px-2.5 py-1.5 text-xs text-white sm:col-span-2"
                                />
                                <select
                                  value={editMemCat}
                                  onChange={(e) =>
                                    setEditMemCat(e.target.value as MemoryCategory)
                                  }
                                  className="chrome-focus rounded-lg border border-white/15 bg-[#080a0f] px-2 py-1.5 text-xs text-white"
                                >
                                  <option value="Preference">Preference</option>
                                  <option value="Order">Order</option>
                                  <option value="Issue">Issue</option>
                                  <option value="Interaction">Interaction</option>
                                </select>
                              </div>
                              <textarea
                                rows={2}
                                value={editMemText}
                                onChange={(e) => setEditMemText(e.target.value)}
                                className="chrome-focus w-full rounded-lg border border-white/15 bg-[#080a0f] px-2.5 py-1.5 text-xs text-white"
                              />
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setEditingMemId(null)}
                                  className="chrome-focus rounded-md px-2.5 py-1 text-[11px] text-[#9aa8bd] hover:text-white"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (onUpdateMemory && editMemTitle.trim() && editMemText.trim()) {
                                      onUpdateMemory(m.id, {
                                        category: editMemCat,
                                        title: editMemTitle.trim(),
                                        text: editMemText.trim(),
                                        source: editMemSource || m.source,
                                      });
                                    }
                                    setEditingMemId(null);
                                  }}
                                  className="chrome-focus inline-flex items-center gap-1 rounded-md border border-white/20 bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/15"
                                >
                                  <Check className="h-3 w-3" />
                                  Save
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="flex items-start justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={() => onOpenMemoryBank(m.id)}
                                  className="chrome-focus min-w-0 text-left"
                                >
                                  <div className="text-[11px] text-[#8b99af]">
                                    {m.category} · Created {createdLabel} · Updated {m.updatedAt} ·{' '}
                                    <span className="font-mono tabular">{m.recallCount} recalls</span>
                                  </div>
                                  <div className="mt-0.5 text-sm font-medium text-[#eef2f8] hover:underline">
                                    {m.title}
                                  </div>
                                </button>
                                <div className="flex items-center gap-1 shrink-0">
                                  {onUpdateMemory && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingMemId(m.id);
                                        setEditMemTitle(m.title);
                                        setEditMemText(m.text);
                                        setEditMemCat(m.category);
                                        setEditMemSource(m.source);
                                      }}
                                      aria-label={`Edit ${m.title}`}
                                      className="chrome-focus rounded-md p-1.5 text-[#8b99af] hover:bg-white/[0.06] hover:text-white"
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                  {onDeleteMemory && (
                                    <button
                                      type="button"
                                      onClick={() => onDeleteMemory(m.id)}
                                      aria-label={`Delete ${m.title}`}
                                      className="chrome-focus rounded-md p-1.5 text-[#8b99af] hover:bg-white/[0.06] hover:text-[#fca5a5]"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                </div>
                              </div>
                              <p className="mt-1.5 text-xs leading-relaxed text-[#a6b4c8]">
                                {m.text}
                              </p>
                              <div className="mt-1.5 font-mono text-[10px] text-[#6d7b91]">
                                Source: {m.source}
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="lg:col-span-5 space-y-5">
                <div>
                  <h3 className="text-sm font-semibold text-[#e6ecf5]">
                    Linked conversations ({selectedThreads.length})
                  </h3>
                  <div className="mt-3 space-y-2.5">
                    {selectedThreads.length === 0 ? (
                      <p className="text-xs text-[#7c8ba2]">
                        No conversation threads recorded yet.
                      </p>
                    ) : (
                      selectedThreads.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => onOpenConversation(t.id)}
                          className="chrome-focus flex w-full items-start justify-between gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-left transition-colors hover:border-white/15 hover:bg-white/[0.05]"
                        >
                          <div className="min-w-0">
                            <div className="text-xs text-[#8b99af]">
                              {t.channel} · {t.status} · {t.updatedLabel}
                            </div>
                            <div className="mt-0.5 text-sm font-medium text-[#eef2f8]">
                              {t.title}
                            </div>
                          </div>
                          <ArrowUpRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#8b99af]" />
                        </button>
                      ))
                    )}
                  </div>
                </div>

                <div>
                  <h3 className="text-sm font-semibold text-[#e6ecf5]">
                    Memory activity ({selectedActivity.length})
                  </h3>
                  <div className="mt-3 divide-y divide-white/[0.05] rounded-xl border border-white/[0.06] bg-white/[0.015] px-3">
                    {selectedActivity.length === 0 ? (
                      <p className="py-4 text-xs text-[#7c8ba2]">
                        No recent creation, update, or retrieval activity for this account.
                      </p>
                    ) : (
                      selectedActivity.map((act) => (
                        <div key={act.id} className="py-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-[#e2e8f0] capitalize">
                              {act.type} · {act.memoryTitle}
                            </span>
                            <span className="font-mono text-[10px] text-[#75849a] tabular shrink-0">
                              {act.timestamp}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] text-[#8d9cb2]">{act.detail}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
