import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  Brain,
  LayoutGrid,
  MessageSquare,
  Search,
  Users,
} from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import type {
  Conversation,
  Customer,
  Memory,
  NavSection,
} from '../types/memoracx';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (section: NavSection, entityId?: string) => void;
  memories: Memory[];
  conversations: Conversation[];
  customers: Customer[];
}

interface CommandItem {
  id: string;
  group: string;
  title: string;
  subtitle: string;
  section: NavSection;
  entityId?: string;
  icon: typeof LayoutGrid;
}

export function CommandPalette({
  open,
  onClose,
  onNavigate,
  memories,
  conversations,
  customers,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open]);

  const items = useMemo<CommandItem[]>(() => {
    const base: CommandItem[] = [
      {
        id: 'nav-overview',
        group: 'Navigation',
        title: 'Overview',
        subtitle: 'KPI strip and interactive card deck',
        section: 'overview',
        icon: LayoutGrid,
      },
      {
        id: 'nav-knowledge',
        group: 'Navigation',
        title: 'Knowledge Base',
        subtitle: 'Upload, extract, index, and retrieve company documents',
        section: 'knowledge',
        icon: BookOpen,
      },
      {
        id: 'nav-memory',
        group: 'Navigation',
        title: 'Memory Center',
        subtitle: 'Search, pin, and organize customer memories',
        section: 'memory',
        icon: Brain,
      },
      {
        id: 'nav-conversations',
        group: 'Navigation',
        title: 'Conversations',
        subtitle: 'Support threads with recalled context',
        section: 'conversations',
        icon: MessageSquare,
      },
      {
        id: 'nav-customers',
        group: 'Navigation',
        title: 'Customers',
        subtitle: 'Directory and Hindsight bank identifiers',
        section: 'customers',
        icon: Users,
      },
      {
        id: 'nav-analytics',
        group: 'Navigation',
        title: 'Analytics',
        subtitle: 'CSAT, resolution, and recall trends',
        section: 'analytics',
        icon: BarChart3,
      },
      {
        id: 'nav-settings',
        group: 'Navigation',
        title: 'AI & System',
        subtitle: 'Groq config, Hindsight settings, and error logs',
        section: 'settings',
        icon: LayoutGrid,
      },
    ];

    const memItems: CommandItem[] = memories.slice(0, 6).map((m) => ({
      id: `mem-${m.id}`,
      group: 'Memories',
      title: m.title,
      subtitle: `${m.category} · ${m.source}`,
      section: 'memory',
      entityId: m.id,
      icon: Brain,
    }));

    const convItems: CommandItem[] = conversations.slice(0, 5).map((c) => ({
      id: `conv-${c.id}`,
      group: 'Conversations',
      title: c.title,
      subtitle: `${c.channel} · ${c.status}`,
      section: 'conversations',
      entityId: c.id,
      icon: MessageSquare,
    }));

    const custItems: CommandItem[] = customers.slice(0, 5).map((c) => ({
      id: `cust-${c.id}`,
      group: 'Customers',
      title: c.name,
      subtitle: `${c.company} · ${c.email}`,
      section: 'customers',
      entityId: c.id,
      icon: Users,
    }));

    const all = [...base, ...memItems, ...convItems, ...custItems];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q)
    );
  }, [query, memories, conversations, customers]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % Math.max(1, items.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex(
          (prev) => (prev - 1 + Math.max(1, items.length)) % Math.max(1, items.length)
        );
      } else if (e.key === 'Enter' && items[selectedIndex]) {
        e.preventDefault();
        const chosen = items[selectedIndex];
        onNavigate(chosen.section, chosen.entityId);
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, items, selectedIndex, onNavigate, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
          role="dialog"
          aria-modal="true"
          aria-label="Quick search"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/72 backdrop-blur-sm"
          />
          <motion.div
            initial={{ opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            className="glass-panel-elevated rim-highlight relative z-10 w-full max-w-xl overflow-hidden rounded-2xl"
          >
            <div className="flex items-center gap-3 border-b border-white/[0.08] px-4 py-3.5">
              <Search className="h-4 w-4 text-[#8d9cb2]" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search views, customer memories, threads, or accounts..."
                className="w-full bg-transparent text-sm text-white placeholder:text-[#68768c] focus:outline-none"
              />
              <button
                type="button"
                onClick={onClose}
                className="chrome-focus rounded-md border border-white/10 px-2 py-0.5 font-mono text-[11px] text-[#94a3b8] hover:text-white"
              >
                Esc
              </button>
            </div>

            <div className="max-h-[380px] overflow-y-auto p-2">
              {items.length === 0 ? (
                <div className="px-4 py-10 text-center text-sm text-[#8594aa]">
                  No matching views, memories, or accounts found.
                </div>
              ) : (
                items.map((item, idx) => {
                  const Icon = item.icon;
                  const active = idx === selectedIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => {
                        onNavigate(item.section, item.entityId);
                        onClose();
                      }}
                      className={`chrome-focus flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                        active
                          ? 'bg-white/[0.08] text-white'
                          : 'text-[#b2bccb] hover:bg-white/[0.04]'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <Icon className="h-4 w-4 shrink-0 text-[#9aa8bd]" />
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium">
                            {item.title}
                          </div>
                          <div className="truncate text-xs text-[#78879d]">
                            {item.group} · {item.subtitle}
                          </div>
                        </div>
                      </div>
                      <ArrowRight
                        className={`h-3.5 w-3.5 shrink-0 transition-opacity ${
                          active ? 'opacity-90 text-white' : 'opacity-0'
                        }`}
                      />
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
