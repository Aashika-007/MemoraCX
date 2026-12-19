import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Play,
  RotateCcw,
  Save,
} from 'lucide-react';
import { motion } from 'framer-motion';
import { SYSTEM_STACK } from '../data/seed';
import {
  fetchAiStatus,
  runAiSupportPipeline,
  type AiIntegrationStatus,
  type AiRespondResult,
  type ExtractedMemoryCandidate,
} from '../lib/aiClient';
import {
  PROMPT_TEMPLATES,
  runIsolatedRecall,
  type RetrievalMatch,
} from '../lib/memoryEngine';
import { retrieveKnowledgeChunks } from '../lib/knowledgeEngine';
import type {
  ChatMessage,
  Customer,
  KnowledgeDoc,
  Memory,
  SystemConfig,
  SystemEvent,
} from '../types/memoracx';
import { MagneticButton, TiltGlassCard } from './MotionPrimitives';

interface SystemSettingsViewProps {
  config: SystemConfig;
  events: SystemEvent[];
  customers: Customer[];
  memories: Memory[];
  knowledgeDocs: KnowledgeDoc[];
  onSaveConfig: (next: SystemConfig) => Promise<void> | void;
  onToggleEventResolved: (id: string, resolved: boolean) => void;
  onLogRetrieval: (
    customerId: string,
    query: string,
    usedMemories: RetrievalMatch[]
  ) => void;
  onRetainExtractedMemory?: (
    customerId: string,
    candidate: ExtractedMemoryCandidate
  ) => Promise<void> | void;
}

const SAMPLE_QUERIES: Record<string, string[]> = {
  'demo-customer-001': [
    'How many seats are on our PO-4418 renewal and who gets the invoice?',
    'Was the Okta SAML certificate issue resolved?',
    'Send a concise escalation summary email.',
  ],
  'customer-002': [
    'When can we schedule a callback for #HL-8924?',
    'Where are the 12 handheld scanners shipping?',
  ],
};

export function SystemSettingsView({
  config,
  events,
  customers,
  memories,
  knowledgeDocs,
  onSaveConfig,
  onToggleEventResolved,
  onLogRetrieval,
  onRetainExtractedMemory,
}: SystemSettingsViewProps) {
  const [tab, setTab] = useState<'config' | 'playground' | 'health'>('config');
  const [draft, setDraft] = useState<SystemConfig>(config);
  const [saving, setSaving] = useState(false);
  const [aiStatus, setAiStatus] = useState<AiIntegrationStatus | null>(null);

  useEffect(() => {
    setDraft(config);
  }, [config]);

  useEffect(() => {
    let active = true;
    fetchAiStatus()
      .then((status) => {
        if (active) setAiStatus(status);
      })
      .catch(() => {
        if (active) setAiStatus(null);
      });
    return () => {
      active = false;
    };
  }, []);

  const [eventFilter, setEventFilter] = useState<'all' | 'open'>('all');

  // Playground multi-turn simulation state
  const [testCustomerId, setTestCustomerId] = useState(
    customers[0]?.id ?? ''
  );
  const [testQuery, setTestQuery] = useState(
    'How many seats are on our PO-4418 renewal and who gets the invoice?'
  );
  const [runningTest, setRunningTest] = useState(false);
  const [serverResult, setServerResult] = useState<AiRespondResult | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [simHistory, setSimHistory] = useState<ChatMessage[]>([]);
  const [retainedKeys, setRetainedKeys] = useState<Set<string>>(new Set());
  const [testRunAt, setTestRunAt] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  useEffect(() => {
    if (!testCustomerId && customers[0]?.id) {
      setTestCustomerId(customers[0].id);
    }
  }, [customers, testCustomerId]);

  const testResult = useMemo(
    () => runIsolatedRecall(testCustomerId, testQuery, memories, draft),
    [testCustomerId, testQuery, memories, draft]
  );

  const kbMatches = useMemo(
    () => retrieveKnowledgeChunks(testQuery, knowledgeDocs, 3),
    [testQuery, knowledgeDocs]
  );

  const assembledPromptWithKb = useMemo(() => {
    if (serverResult) return serverResult.assembledPrompt;
    const kbBlock =
      kbMatches.length > 0
        ? kbMatches
            .map(
              (m, i) =>
                `[KB-${i + 1}] (${m.doc.category}, score ${m.score.toFixed(2)}) ${m.doc.title}: ${m.chunk.text}`
            )
            .join('\n')
        : '(No company knowledge base chunks matched this query.)';
    return `${testResult.assembledPrompt}\n\nCOMPANY KNOWLEDGE BASE CONTEXT:\n${kbBlock}`;
  }, [serverResult, testResult.assembledPrompt, kbMatches]);

  const selectedCustomer = customers.find((c) => c.id === testCustomerId);
  const visibleEvents =
    eventFilter === 'open' ? events.filter((e) => !e.resolved) : events;
  const promptTokenEstimate = Math.max(
    1,
    Math.round(draft.systemPrompt.length / 4)
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveConfig(draft);
    } finally {
      setSaving(false);
    }
  };

  const handleRunPlayground = async () => {
    if (!testCustomerId || !testQuery.trim() || runningTest) return;
    setRunningTest(true);
    setServerError(null);
    const query = testQuery.trim();
    try {
      const res = await runAiSupportPipeline({
        customerId: testCustomerId,
        customerName: selectedCustomer?.name ?? 'Customer',
        message: query,
        history: simHistory,
        memories: memories.filter((m) => m.customerId === testCustomerId),
        knowledgeMatches: kbMatches,
        config: draft,
        autoRetain: false,
      });
      setServerResult(res);
      const stamp = new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      setSimHistory((prev) => [
        ...prev,
        { id: `sim-u-${Date.now()}`, role: 'user', content: query, timestamp: stamp },
        {
          id: `sim-a-${Date.now() + 1}`,
          role: 'assistant',
          content: res.reply,
          timestamp: stamp,
          recalledMemoryIds: res.usedMemories.map((u) => u.memory.id),
        },
      ]);
      onLogRetrieval(
        testCustomerId,
        query,
        res.usedMemories.map((u) => ({
          memory: u.memory,
          score: u.score,
          passedThreshold: u.passedThreshold,
          matchedTerms: u.matchedTerms,
        }))
      );
      setTestRunAt(stamp);
    } catch (err) {
      setServerError(
        err instanceof Error ? err.message : 'Unable to execute AI pipeline.'
      );
    } finally {
      setRunningTest(false);
    }
  };

  const handleCopyPrompt = () => {
    navigator.clipboard?.writeText(assembledPromptWithKb).catch(() => {});
    setCopiedPrompt(true);
    setTimeout(() => setCopiedPrompt(false), 1800);
  };

  return (
    <div className="space-y-6">
      {/* Header & Clean Segmented Tabs */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight chrome-text sm:text-[28px]">
            AI &amp; system
          </h1>
          <p className="mt-1 text-sm text-[#8d9bb2]">
            Model settings, prompt management, isolated recall testing, and system health.
          </p>
        </div>

        <div
          className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.07] bg-white/[0.02] p-0.5 self-start sm:self-auto"
          role="tablist"
          aria-label="AI and system sections"
        >
          {(
            [
              { id: 'config', label: 'Model & prompts' },
              { id: 'playground', label: 'AI playground' },
              { id: 'health', label: 'Health & stack' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`chrome-focus relative rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                tab === item.id ? 'text-[#07090d]' : 'text-[#8e9cb2] hover:text-white'
              }`}
            >
              {tab === item.id && (
                <motion.span
                  layoutId="aiSettingsTab"
                  transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                  className="absolute inset-0 rounded-md chrome-surface"
                  aria-hidden="true"
                />
              )}
              <span className="relative z-10">{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: Model & Prompt Management */}
      {tab === 'config' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
          <form onSubmit={handleSave} className="lg:col-span-8">
            <TiltGlassCard className="p-6 space-y-5" maxTilt={1.2}>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-4">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">
                    Groq inference &amp; Hindsight recall
                  </h2>
                  <p className="mt-0.5 text-xs text-[#7c8ba2]">
                    Groq: {aiStatus?.groqConfigured ? 'Connected (server key)' : 'Local grounded preview'}
                    {' · '}
                    Hindsight: {aiStatus?.hindsightConfigured ? 'Connected (live bank)' : 'Isolated Firestore bank'}
                  </p>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#dce3ee]">
                  <input
                    type="checkbox"
                    checked={draft.memoryEnabled}
                    onChange={(e) =>
                      setDraft((p) => ({ ...p, memoryEnabled: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-white/20 bg-[#0b0e15] accent-slate-200"
                  />
                  Long-term memory enabled
                </label>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="space-y-1.5 text-xs text-[#94a3b8]">
                  <span>Groq model</span>
                  <select
                    value={draft.groqModel}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        groqModel: e.target.value as SystemConfig['groqModel'],
                      }))
                    }
                    className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white"
                  >
                    <option value="llama-3.3-70b-versatile">
                      llama-3.3-70b-versatile (highest quality)
                    </option>
                    <option value="llama-3.1-8b-instant">
                      llama-3.1-8b-instant (lowest latency)
                    </option>
                    <option value="mixtral-8x7b-32768">
                      mixtral-8x7b-32768 (32k context)
                    </option>
                  </select>
                </label>

                <label className="space-y-1.5 text-xs text-[#94a3b8]">
                  <span>Max output tokens</span>
                  <input
                    type="number"
                    min={128}
                    max={8192}
                    step={64}
                    value={draft.maxTokens}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        maxTokens: Number(e.target.value || 1024),
                      }))
                    }
                    className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 font-mono text-sm text-white tabular"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
                <label className="space-y-2 text-xs text-[#94a3b8]">
                  <div className="flex justify-between">
                    <span>Temperature</span>
                    <span className="font-mono text-white tabular">
                      {draft.temperature.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.05}
                    value={draft.temperature}
                    onChange={(e) =>
                      setDraft((p) => ({ ...p, temperature: Number(e.target.value) }))
                    }
                    className="w-full accent-slate-200"
                  />
                </label>

                <label className="space-y-2 text-xs text-[#94a3b8]">
                  <div className="flex justify-between">
                    <span>Recall top-K</span>
                    <span className="font-mono text-white tabular">{draft.recallTopK}</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={20}
                    step={1}
                    value={draft.recallTopK}
                    onChange={(e) =>
                      setDraft((p) => ({ ...p, recallTopK: Number(e.target.value) }))
                    }
                    className="w-full accent-slate-200"
                  />
                </label>

                <label className="space-y-2 text-xs text-[#94a3b8]">
                  <div className="flex justify-between">
                    <span>Similarity threshold</span>
                    <span className="font-mono text-white tabular">
                      {draft.recallThreshold.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={draft.recallThreshold}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        recallThreshold: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-slate-200"
                  />
                </label>
              </div>

              <label className="block space-y-1.5 text-xs text-[#94a3b8]">
                <div className="flex items-center justify-between">
                  <span>System instructions</span>
                  <span className="font-mono text-[#75849a] tabular">
                    ~{promptTokenEstimate} tokens
                  </span>
                </div>
                <textarea
                  rows={5}
                  value={draft.systemPrompt}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, systemPrompt: e.target.value }))
                  }
                  className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3.5 py-2.5 text-sm leading-relaxed text-white placeholder:text-[#66758c]"
                />
              </label>

              <div className="flex items-center justify-between gap-4 border-t border-white/[0.06] pt-4">
                <span className="text-xs text-[#75849a]">
                  Updated: {config.updatedLabel || 'Sample defaults'}
                </span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setTab('playground')}
                    className="chrome-focus rounded-lg border border-white/10 px-3.5 py-2 text-xs font-medium text-[#dce3ee] hover:bg-white/[0.05]"
                  >
                    Test in playground
                  </button>
                  <MagneticButton
                    type="submit"
                    variant="chrome"
                    disabled={saving}
                    className="rounded-lg"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {saving ? 'Saving...' : 'Save configuration'}
                  </MagneticButton>
                </div>
              </div>
            </TiltGlassCard>
          </form>

          {/* Prompt Templates Sidebar */}
          <TiltGlassCard className="lg:col-span-4 p-5 space-y-3" maxTilt={1.2}>
            <div>
              <h2 className="font-display text-base font-semibold text-white">
                Prompt presets
              </h2>
              <p className="mt-0.5 text-xs text-[#7c8ba2]">
                Apply a preset into system instructions and tuning sliders.
              </p>
            </div>
            <div className="space-y-2.5 pt-1">
              {PROMPT_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      systemPrompt: tpl.prompt,
                      temperature: tpl.temperature,
                      recallTopK: tpl.topK,
                      recallThreshold: tpl.threshold,
                    }))
                  }
                  className="chrome-focus w-full rounded-xl border border-white/[0.07] bg-white/[0.02] p-3.5 text-left transition-colors hover:border-white/20 hover:bg-white/[0.05]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-[#f1f5f9]">
                      {tpl.name}
                    </span>
                    <span className="font-mono text-[10px] text-[#7c8ba2] tabular">
                      T {tpl.temperature} · K {tpl.topK}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[#8d9cb2]">
                    {tpl.description}
                  </p>
                </button>
              ))}
            </div>
          </TiltGlassCard>
        </div>
      )}

      {/* TAB 2: AI Testing & Isolated Memory Retrieval Playground */}
      {tab === 'playground' && (
        <div className="space-y-5">
          <TiltGlassCard className="p-6 space-y-4" maxTilt={1}>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
              <label className="space-y-1.5 text-xs text-[#94a3b8] md:col-span-4">
                <span>Isolated customer bank</span>
                <select
                  value={testCustomerId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setTestCustomerId(nextId);
                    setSimHistory([]);
                    setServerResult(null);
                    setServerError(null);
                    const samples = SAMPLE_QUERIES[nextId];
                    if (samples?.[0]) setTestQuery(samples[0]);
                  }}
                  className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white"
                >
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {c.company}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1.5 text-xs text-[#94a3b8] md:col-span-8">
                <span>Simulate customer message</span>
                <div className="flex gap-2">
                  <input
                    value={testQuery}
                    onChange={(e) => setTestQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleRunPlayground();
                      }
                    }}
                    placeholder="Enter a customer question to inspect memory recall & extraction..."
                    className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white placeholder:text-[#66758c]"
                  />
                  <MagneticButton
                    variant="chrome"
                    onClick={handleRunPlayground}
                    disabled={runningTest || !testCustomerId}
                    className="rounded-lg shrink-0"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {runningTest ? 'Running...' : 'Run test'}
                  </MagneticButton>
                </div>
              </label>
            </div>

            {serverError && (
              <div className="rounded-lg border border-[#f87171]/35 bg-[#f87171]/10 px-3 py-2 text-xs text-[#fecaca]">
                {serverError}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#7c8ba2]">
              <span className="font-mono break-all">
                Bank: {serverResult?.bankId || selectedCustomer?.bankId || `memoracx-customer-${testCustomerId}`}
              </span>
              <span className="font-mono tabular">
                {(serverResult ? serverResult.usedMemories.length : testResult.usedMemories.length)}/
                {(serverResult ? serverResult.matches.length : testResult.matches.length)} matched · ~
                {serverResult?.estimatedTokens ?? testResult.estimatedTokens} tokens
                {serverResult ? ` · ${serverResult.latencyMs}ms` : ''}
                {testRunAt ? ` · Run at ${testRunAt}` : ''}
              </span>
            </div>

            {simHistory.length > 0 && (
              <div className="flex items-center justify-between border-t border-white/[0.06] pt-3 text-xs text-[#8d9bb2]">
                <span>Simulated turns in temporary context: {Math.ceil(simHistory.length / 2)}</span>
                <button
                  type="button"
                  onClick={() => {
                    setSimHistory([]);
                    setServerResult(null);
                  }}
                  className="chrome-focus rounded-md px-2 py-1 text-xs text-[#9aa8bd] hover:bg-white/[0.05] hover:text-white"
                >
                  Clear conversation
                </button>
              </div>
            )}

            {SAMPLE_QUERIES[testCustomerId] && (
              <div className="flex flex-wrap gap-2 pt-1">
                {SAMPLE_QUERIES[testCustomerId].map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setTestQuery(q)}
                    className="chrome-focus rounded-lg border border-white/[0.08] bg-white/[0.02] px-2.5 py-1 text-xs text-[#a4b2c6] hover:border-white/20 hover:text-white"
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}
          </TiltGlassCard>

          {/* 3 Transparent Inspection Panels */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-stretch">
            {/* 1. Retrieved Memories */}
            <TiltGlassCard className="lg:col-span-5 p-5 flex flex-col" maxTilt={1.2}>
              <h2 className="font-display text-sm font-semibold text-white">
                1. Retrieved memories ({testResult.usedMemories.length})
              </h2>
              <p className="mt-0.5 text-xs text-[#7c8ba2]">
                Filtered strictly inside this customer’s bank (threshold{' '}
                {draft.recallThreshold.toFixed(2)})
              </p>

              <div className="mt-4 space-y-2.5 flex-1">
                {testResult.matches.length === 0 ? (
                  <p className="text-xs text-[#75849a]">
                    No memories stored for this customer yet.
                  </p>
                ) : (
                  testResult.matches.map((m) => (
                    <div
                      key={m.memory.id}
                      className={`rounded-xl border p-3 ${
                        m.passedThreshold
                          ? 'border-white/20 bg-white/[0.05]'
                          : 'border-white/[0.06] bg-white/[0.015] opacity-65'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-[#f1f5f9] truncate">
                          {m.memory.title}
                        </span>
                        <span className="font-mono text-[#dce3ee] tabular shrink-0">
                          {m.score.toFixed(2)}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[#95a3b8] line-clamp-2">
                        {m.memory.text}
                      </p>
                      <div className="mt-1.5 text-[11px] text-[#75849a]">
                        {m.memory.category} ·{' '}
                        {m.passedThreshold ? 'Included in prompt' : 'Below threshold'}
                      </div>
                    </div>
                  ))
                )}
              </div>
              <div className="mt-4 pt-3 border-t border-white/[0.06]">
                <div className="text-xs font-medium text-[#dce3ee]">
                  Knowledge base matches ({kbMatches.length})
                </div>
                <div className="mt-2 space-y-2">
                  {kbMatches.length === 0 ? (
                    <p className="text-xs text-[#75849a]">
                      No company document chunks matched.
                    </p>
                  ) : (
                    kbMatches.map((km) => (
                      <div
                        key={km.chunk.id}
                        className="rounded-xl border border-white/15 bg-white/[0.03] p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate font-medium text-[#e6ecf5]">
                            {km.doc.title}
                          </span>
                          <span className="font-mono text-[#cbd5e1] tabular shrink-0">
                            {km.score.toFixed(2)}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-[#95a3b8] line-clamp-2">
                          {km.chunk.text}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </TiltGlassCard>

            {/* 2. Assembled Prompt + 3. Response Preview */}
            <div className="lg:col-span-7 flex flex-col gap-5">
              <TiltGlassCard className="p-5" maxTilt={1}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-sm font-semibold text-white">
                    2. Assembled Groq prompt
                  </h2>
                  <button
                    type="button"
                    onClick={handleCopyPrompt}
                    className="chrome-focus inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-[#9aa8bd] hover:bg-white/[0.05] hover:text-white"
                  >
                    {copiedPrompt ? (
                      <>
                        <Check className="h-3 w-3" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
                <pre className="mt-3 max-h-[210px] overflow-auto rounded-xl border border-white/[0.07] bg-[#06070a]/90 p-3.5 font-mono text-[11.5px] leading-relaxed text-[#c6d0df] whitespace-pre-wrap">
                  {assembledPromptWithKb}
                </pre>
              </TiltGlassCard>

              <TiltGlassCard className="p-5" maxTilt={1}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-sm font-semibold text-white">
                    3. Generated response &amp; memory triage
                  </h2>
                  <span className="font-mono text-[11px] text-[#75849a]">
                    {serverResult
                      ? serverResult.provider === 'groq-live'
                        ? `Groq live · ${serverResult.model}`
                        : 'Grounded backend preview'
                      : 'Click Run test to invoke backend'}
                  </span>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-[#e6ecf5]">
                  {serverResult ? serverResult.reply : testResult.previewReply}
                </p>

                {serverResult && (
                  <div className="mt-4 rounded-xl border border-white/[0.07] bg-white/[0.02] p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[#dce3ee]">
                        Selective memory extraction
                      </span>
                      <span className="font-mono text-[10px] text-[#7c8ba2]">
                        {serverResult.extraction.extractor === 'groq-live'
                          ? 'Groq triage'
                          : 'Selective heuristic'}
                      </span>
                    </div>
                    <p className="text-xs text-[#8d9bb2]">
                      {serverResult.extraction.reason}
                    </p>
                    {serverResult.extraction.shouldRetain &&
                      serverResult.extraction.memories.length > 0 && (
                        <div className="space-y-2 pt-1">
                          {serverResult.extraction.memories.map((cand, idx) => {
                            const key = `${testCustomerId}-${cand.title}-${idx}`;
                            const isSaved = retainedKeys.has(key);
                            return (
                              <div
                                key={key}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#080a0f]/80 px-3 py-2"
                              >
                                <div className="min-w-0 flex-1 text-xs">
                                  <span className="font-medium text-white">
                                    {cand.title}
                                  </span>
                                  <span className="mx-1.5 text-[#4b586e]">·</span>
                                  <span className="text-[#94a3b8]">
                                    {cand.category}
                                  </span>
                                  <p className="mt-0.5 text-[11px] text-[#9aa8bd]">
                                    {cand.text}
                                  </p>
                                </div>
                                {onRetainExtractedMemory && (
                                  <button
                                    type="button"
                                    disabled={isSaved}
                                    onClick={async () => {
                                      await onRetainExtractedMemory(testCustomerId, cand);
                                      setRetainedKeys((prev) => new Set(prev).add(key));
                                    }}
                                    className="chrome-focus shrink-0 rounded-md border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/[0.12] disabled:opacity-50"
                                  >
                                    {isSaved ? 'Retained' : 'Retain to bank'}
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    {serverResult.warnings.length > 0 && (
                      <p className="text-[11px] text-[#fcd34d]">
                        {serverResult.warnings[0]}
                      </p>
                    )}
                  </div>
                )}

                {(!aiStatus?.groqConfigured || !aiStatus?.hindsightConfigured) && (
                  <p className="mt-3 border-t border-white/[0.06] pt-2.5 text-[11px] text-[#75849a]">
                    Set <span className="font-mono">GROQ_API_KEY</span>,{' '}
                    <span className="font-mono">HINDSIGHT_API_KEY</span>, and{' '}
                    <span className="font-mono">HINDSIGHT_BASE_URL</span> in server
                    secrets to activate live external calls automatically.
                  </p>
                )}
              </TiltGlassCard>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Health Log & Confirmed Stack */}
      {tab === 'health' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
          <TiltGlassCard className="lg:col-span-8 p-6" interactive={false}>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-4">
              <div>
                <h2 className="font-display text-base font-semibold text-white">
                  API errors &amp; system health
                </h2>
                <p className="mt-0.5 text-xs text-[#7c8ba2]">
                  Admin-only diagnostic events
                </p>
              </div>
              <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.07] bg-white/[0.02] p-0.5">
                {(['all', 'open'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setEventFilter(f)}
                    className={`chrome-focus rounded-md px-3 py-1 text-xs font-medium capitalize ${
                      eventFilter === f
                        ? 'chrome-surface text-[#07090d]'
                        : 'text-[#8e9cb2] hover:text-white'
                    }`}
                  >
                    {f === 'all' ? 'All' : 'Open'}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-2 divide-y divide-white/[0.05]">
              {visibleEvents.length === 0 ? (
                <div className="py-8 text-center text-sm text-[#7c8ba2]">
                  No open alerts.
                </div>
              ) : (
                visibleEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-medium text-[#e6ecf5]">{ev.serviceName}</span>
                        <span aria-hidden="true" className="text-[#4b586e]">·</span>
                        <span
                          className={
                            ev.severity === 'error'
                              ? 'text-[#fca5a5]'
                              : ev.severity === 'warning'
                                ? 'text-[#fcd34d]'
                                : 'text-[#9aa8bd]'
                          }
                        >
                          {ev.severity}
                        </span>
                        <span aria-hidden="true" className="text-[#4b586e]">·</span>
                        <span className="font-mono text-[#7c8ba2]">{ev.code}</span>
                        <span aria-hidden="true" className="text-[#4b586e]">·</span>
                        <span className="font-mono text-[#6c7b91] tabular">
                          {ev.timestamp}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-[#a6b4c8]">{ev.message}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onToggleEventResolved(ev.id, !ev.resolved)}
                      className="chrome-focus inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.09] px-3 py-1.5 text-xs font-medium text-[#cbd5e1] hover:bg-white/[0.06] hover:text-white self-start sm:self-center"
                    >
                      {ev.resolved ? (
                        <>
                          <RotateCcw className="h-3 w-3" />
                          Reopen
                        </>
                      ) : (
                        <>
                          <Check className="h-3 w-3" />
                          Resolve
                        </>
                      )}
                    </button>
                  </div>
                ))
              )}
            </div>
          </TiltGlassCard>

          <TiltGlassCard className="lg:col-span-4 p-6" maxTilt={1.2}>
            <h2 className="font-display text-base font-semibold text-white">
              Confirmed stack
            </h2>
            <p className="mt-0.5 text-xs text-[#7c8ba2]">Target architecture</p>
            <dl className="mt-4 divide-y divide-white/[0.06]">
              {SYSTEM_STACK.map((item) => (
                <div
                  key={item.layer}
                  className="flex items-start justify-between gap-3 py-2.5"
                >
                  <dt className="text-xs text-[#7d8ca3]">{item.layer}</dt>
                  <dd className="text-right text-xs font-medium text-[#dce3ee]">
                    {item.value}
                  </dd>
                </div>
              ))}
            </dl>
          </TiltGlassCard>
        </div>
      )}
    </div>
  );
}
