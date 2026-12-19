import { useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  FileText,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import type {
  KnowledgeCategory,
  KnowledgeDoc,
  KnowledgeDocType,
} from '../types/memoracx';
import {
  buildKnowledgeDocFromInput,
  extractDocumentContent,
  formatBytes,
  retrieveKnowledgeChunks,
} from '../lib/knowledgeEngine';
import {
  indexKnowledgeDocument,
  searchKnowledgeVectorIndex,
  type KbVectorSearchMatch,
} from '../lib/aiClient';
import { MagneticButton, TiltGlassCard } from './MotionPrimitives';

interface KnowledgeBaseViewProps {
  docs: KnowledgeDoc[];
  adminEmail?: string | null;
  onAddDoc: (doc: KnowledgeDoc, rawFile?: File | null) => Promise<void> | void;
  onReindexDoc: (docId: string, updated?: Partial<KnowledgeDoc>) => Promise<void> | void;
  onDeleteDoc: (docId: string) => void;
  onLogKbRetrieval?: (query: string, matchCount: number, latencyMs: number, provider: string) => void;
}

const CATEGORIES: Array<'All' | KnowledgeCategory> = [
  'All',
  'Policies',
  'Billing',
  'Product',
  'Technical',
  'FAQ',
];

export function KnowledgeBaseView({
  docs,
  adminEmail,
  onAddDoc,
  onReindexDoc,
  onDeleteDoc,
  onLogKbRetrieval,
}: KnowledgeBaseViewProps) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'All' | KnowledgeCategory>('All');
  const [selectedId, setSelectedId] = useState<string>(docs[0]?.id ?? '');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [retrievalQuery, setRetrievalQuery] = useState('');
  const [vectorSearching, setVectorSearching] = useState(false);
  const [vectorResults, setVectorResults] = useState<{
    query: string;
    matches: KbVectorSearchMatch[];
    provider: string;
    latencyMs: number;
  } | null>(null);

  // Upload composer state
  const [draftTitle, setDraftTitle] = useState('');
  const [draftFileName, setDraftFileName] = useState('');
  const [draftFileType, setDraftFileType] = useState<KnowledgeDocType>('TXT');
  const [draftCategory, setDraftCategory] = useState<KnowledgeCategory>('Policies');
  const [draftSizeBytes, setDraftSizeBytes] = useState(0);
  const [draftText, setDraftText] = useState('');
  const [draftRawFile, setDraftRawFile] = useState<File | null>(null);
  const [extractNote, setExtractNote] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const [reindexingId, setReindexingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter((d) => {
      if (category !== 'All' && d.category !== category) return false;
      if (!q) return true;
      return (
        d.title.toLowerCase().includes(q) ||
        d.fileName.toLowerCase().includes(q) ||
        d.category.toLowerCase().includes(q) ||
        d.previewText.toLowerCase().includes(q)
      );
    });
  }, [docs, search, category]);

  const activeDoc =
    filteredDocs.find((d) => d.id === selectedId) ?? filteredDocs[0] ?? null;

  const stats = useMemo(
    () => ({
      totalDocs: docs.length,
      indexedChunks: docs.reduce((s, d) => s + d.chunkCount, 0),
      totalTokens: docs.reduce((s, d) => s + d.tokenCount, 0),
      totalRecalls: docs.reduce((s, d) => s + d.recallCount, 0),
    }),
    [docs]
  );

  const retrievalMatches = useMemo(
    () =>
      retrievalQuery.trim()
        ? retrieveKnowledgeChunks(retrievalQuery, docs, 4)
        : [],
    [retrievalQuery, docs]
  );

  const handleRunVectorSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = retrievalQuery.trim();
    if (!q || docs.length === 0) return;
    setVectorSearching(true);
    try {
      const res = await searchKnowledgeVectorIndex(q, docs, 4);
      setVectorResults({
        query: q,
        matches: res.matches,
        provider: res.embeddingProvider,
        latencyMs: res.latencyMs,
      });
      onLogKbRetrieval?.(q, res.matches.length, res.latencyMs, res.embeddingProvider);
    } catch {
      const localMatches = retrieveKnowledgeChunks(q, docs, 4).map((m) => ({
        docId: m.doc.id,
        docTitle: m.doc.title,
        category: m.doc.category,
        chunkId: m.chunk.id,
        heading: m.chunk.heading,
        text: m.chunk.text,
        score: m.score,
        embeddingProvider: 'local-lexical-fallback',
      }));
      setVectorResults({
        query: q,
        matches: localMatches,
        provider: 'local-lexical-fallback',
        latencyMs: 0,
      });
    } finally {
      setVectorSearching(false);
    }
  };

  const handleFileSelected = async (file: File) => {
    setExtracting(true);
    setExtractNote(null);
    setDraftRawFile(file);
    try {
      const result = await extractDocumentContent(file);
      setDraftFileName(result.fileName);
      setDraftFileType(result.fileType);
      setDraftSizeBytes(result.sizeBytes);
      setDraftText(result.extractedText);
      if (!draftTitle.trim()) {
        setDraftTitle(
          result.fileName
            .replace(/\.(pdf|docx|doc|txt|md|markdown)$/i, '')
            .replace(/[-_]+/g, ' ')
            .replace(/\b\w/g, (ch) => ch.toUpperCase())
        );
      }
      setExtractNote(result.extractionNote);
    } finally {
      setExtracting(false);
    }
  };

  const handleSubmitUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftTitle.trim() || indexing) return;
    setIndexing(true);
    try {
      let newDoc = buildKnowledgeDocFromInput({
        title: draftTitle.trim(),
        fileName:
          draftFileName.trim() ||
          `${draftTitle.trim().toLowerCase().replace(/\s+/g, '-')}.txt`,
        fileType: draftFileType,
        category: draftCategory,
        sizeBytes: draftSizeBytes || new Blob([draftText]).size,
        rawText: draftText.trim(),
        uploadedBy: adminEmail || 'admin@memoracx.io',
      });

      // Run server-side overlapping chunking + vector embeddings
      if (draftText.trim().length > 0) {
        try {
          const indexed = await indexKnowledgeDocument({
            docId: newDoc.id,
            title: newDoc.title,
            category: newDoc.category,
            text: draftText.trim(),
          });
          if (indexed.chunks.length > 0) {
            newDoc = {
              ...newDoc,
              status: 'Indexed',
              chunkCount: indexed.chunkCount,
              tokenCount: indexed.tokenCount,
              chunks: indexed.chunks,
              embeddingProvider: indexed.embeddingProvider,
            };
          }
        } catch {
          // Proceed with local chunks if embedding server route is temporarily unreachable
        }
      }

      await onAddDoc(newDoc, draftRawFile);
      setSelectedId(newDoc.id);
      setDraftTitle('');
      setDraftFileName('');
      setDraftFileType('TXT');
      setDraftSizeBytes(0);
      setDraftText('');
      setDraftRawFile(null);
      setExtractNote(null);
      setUploadOpen(false);
    } finally {
      setIndexing(false);
    }
  };

  const handleReindexClick = async (doc: KnowledgeDoc) => {
    setReindexingId(doc.id);
    try {
      const combinedText = doc.chunks.map((c) => `${c.heading}\n\n${c.text}`).join('\n\n') || doc.previewText;
      if (combinedText.trim()) {
        try {
          const indexed = await indexKnowledgeDocument({
            docId: doc.id,
            title: doc.title,
            category: doc.category,
            text: combinedText,
          });
          await onReindexDoc(doc.id, {
            status: indexed.chunks.length > 0 ? 'Indexed' : 'Needs Review',
            chunkCount: indexed.chunkCount,
            tokenCount: indexed.tokenCount,
            chunks: indexed.chunks,
            embeddingProvider: indexed.embeddingProvider,
          });
          return;
        } catch {
          // Fall through to metadata-only re-index
        }
      }
      await onReindexDoc(doc.id);
    } finally {
      setReindexingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight chrome-text sm:text-[28px]">
            Knowledge Base
          </h1>
          <p className="mt-1 text-sm text-[#8d9bb2]">
            {stats.totalDocs} documents · {stats.indexedChunks} indexed chunks ·{' '}
            {stats.totalTokens.toLocaleString()} tokens · {stats.totalRecalls} retrievals
          </p>
        </div>

        <MagneticButton
          variant="chrome"
          onClick={() => setUploadOpen((p) => !p)}
          className="rounded-lg self-start sm:self-auto"
        >
          <Upload className="h-4 w-4" />
          Upload document
        </MagneticButton>
      </div>

      {/* Upload & Extraction Composer */}
      <AnimatePresence>
        {uploadOpen && (
          <motion.form
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ type: 'spring', stiffness: 360, damping: 30 }}
            onSubmit={handleSubmitUpload}
            className="glass-panel-elevated rim-highlight rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-base font-semibold text-white">
                  Upload &amp; index company document
                </h2>
                <p className="mt-0.5 text-xs text-[#7c8ba2]">
                  Supports PDF, DOCX, TXT, and Markdown. Metadata persists in Firestore{' '}
                  <span className="font-mono">knowledgeDocs</span>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setUploadOpen(false)}
                aria-label="Close upload form"
                className="chrome-focus rounded-lg p-1.5 text-[#8d9cb2] hover:bg-white/[0.06] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Drag-and-Drop Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                const f = e.dataTransfer.files?.[0];
                if (f) void handleFileSelected(f);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`cursor-pointer rounded-xl border border-dashed px-5 py-6 text-center transition-colors ${
                dragActive
                  ? 'border-white/40 bg-white/[0.07]'
                  : 'border-white/[0.14] bg-white/[0.02] hover:border-white/25 hover:bg-white/[0.04]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,.doc,.txt,.md,.markdown"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFileSelected(f);
                }}
              />
              <Upload className="mx-auto h-5 w-5 text-[#cbd5e1]" />
              <p className="mt-2 text-sm text-[#e6ecf5]">
                {extracting
                  ? 'Extracting document content...'
                  : draftFileName
                    ? `${draftFileName} · ${formatBytes(draftSizeBytes)}`
                    : 'Drop a PDF, DOCX, TXT, or MD file here, or click to browse'}
              </p>
              <p className="mt-1 text-xs text-[#7c8ba2]">
                {extractNote || 'Text is extracted, split into searchable chunks, and indexed locally + saved to Firestore.'}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <label className="space-y-1.5 text-xs text-[#9aa8bd] sm:col-span-2">
                <span>Document title</span>
                <input
                  required
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  placeholder="e.g. Enterprise Return & Refund SLA"
                  className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white placeholder:text-[#66758c]"
                />
              </label>

              <label className="space-y-1.5 text-xs text-[#9aa8bd]">
                <span>Category</span>
                <select
                  value={draftCategory}
                  onChange={(e) => setDraftCategory(e.target.value as KnowledgeCategory)}
                  className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white"
                >
                  <option value="Policies">Policies</option>
                  <option value="Billing">Billing</option>
                  <option value="Product">Product</option>
                  <option value="Technical">Technical</option>
                  <option value="FAQ">FAQ</option>
                </select>
              </label>
            </div>

            <label className="block space-y-1.5 text-xs text-[#9aa8bd]">
              <div className="flex items-center justify-between">
                <span>Extracted / indexed content</span>
                <span className="font-mono text-[#75849a] tabular">
                  ~{Math.round(draftText.length / 4)} tokens
                </span>
              </div>
              <textarea
                rows={4}
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                placeholder="Extracted text appears here automatically, or paste policy text directly for scanned PDFs..."
                className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm leading-relaxed text-white placeholder:text-[#66758c]"
              />
            </label>

            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setUploadOpen(false)}
                className="chrome-focus rounded-lg px-4 py-2 text-sm text-[#9aa8bd] hover:text-white"
              >
                Cancel
              </button>
              <MagneticButton type="submit" variant="chrome" disabled={indexing} className="rounded-lg">
                {indexing ? 'Indexing vectors...' : 'Save & index'}
              </MagneticButton>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      {/* Toolbar: Search + Category Filter */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#738299]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search knowledge base documents..."
            className="chrome-focus glass-panel w-full rounded-lg py-2 pl-9 pr-3 text-sm text-white placeholder:text-[#68768c]"
          />
        </div>

        <div
          className="inline-flex items-center gap-0.5 overflow-x-auto rounded-lg border border-white/[0.07] bg-white/[0.02] p-0.5"
          role="tablist"
          aria-label="Filter knowledge base category"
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
                    layoutId="kbCatActive"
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
      </div>

      {/* Split Desktop View: Document List + Chunk & Retrieval Inspector */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
        <div className="lg:col-span-5 space-y-3">
          {filteredDocs.length === 0 ? (
            <TiltGlassCard className="p-8 text-center" interactive={false}>
              <p className="text-sm text-[#8a99b0]">No matching documents found.</p>
            </TiltGlassCard>
          ) : (
            filteredDocs.map((doc) => {
              const selected = activeDoc?.id === doc.id;
              return (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => setSelectedId(doc.id)}
                  className="chrome-focus w-full text-left rounded-2xl"
                >
                  <TiltGlassCard
                    elevated={selected}
                    maxTilt={1.6}
                    className={`p-4 transition-colors ${
                      selected ? 'ring-1 ring-white/25' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-[11px] text-[#7c8ba2]">
                          <span className="font-mono text-[#dce3ee]">{doc.fileType}</span>
                          <span aria-hidden="true">·</span>
                          <span>{doc.category}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              doc.status === 'Indexed'
                                ? 'text-[#cbd5e1]'
                                : doc.status === 'Processing'
                                  ? 'text-[#fcd34d]'
                                  : 'text-[#fca5a5]'
                            }
                          >
                            {doc.status}
                          </span>
                        </div>
                        <h3 className="mt-1.5 font-display text-[15px] font-semibold text-[#f1f5f9] truncate">
                          {doc.title}
                        </h3>
                        <p className="mt-1 text-xs text-[#8896ab] line-clamp-2">
                          {doc.previewText}
                        </p>
                      </div>
                      <FileText className="h-4 w-4 shrink-0 text-[#7c8ba2]" />
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5 font-mono text-[11px] text-[#75849a] tabular">
                      <span className="truncate">{doc.fileName}</span>
                      <span className="whitespace-nowrap shrink-0">
                        {doc.chunkCount} chunks · {formatBytes(doc.sizeBytes)}
                      </span>
                    </div>
                  </TiltGlassCard>
                </button>
              );
            })
          )}
        </div>

        {/* Right Inspector Panel */}
        <div className="lg:col-span-7 space-y-5">
          {/* Quick Live Hybrid Vector Retrieval Tester */}
          <TiltGlassCard className="p-5" maxTilt={1}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <BookOpen className="h-4 w-4 text-[#cbd5e1]" />
                Hybrid vector retrieval tester
              </div>
              {vectorResults && (
                <span className="font-mono text-[11px] text-[#7c8ba2] tabular">
                  {vectorResults.provider} · {vectorResults.latencyMs}ms
                </span>
              )}
            </div>
            <form onSubmit={handleRunVectorSearch} className="mt-3 flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#738299]" />
                <input
                  value={retrievalQuery}
                  onChange={(e) => setRetrievalQuery(e.target.value)}
                  placeholder="Ask e.g. 'What are the net-30 PO renewal terms?' or 'When do we escalate to human?'"
                  className="chrome-focus w-full rounded-lg border border-white/10 bg-[#07090e]/85 py-2 pl-9 pr-3 text-sm text-white placeholder:text-[#66758c]"
                />
              </div>
              <MagneticButton
                type="submit"
                variant="chrome"
                disabled={vectorSearching || !retrievalQuery.trim()}
                className="rounded-lg px-3.5 py-2 text-xs shrink-0"
                strength={3}
              >
                {vectorSearching ? 'Searching...' : 'Search'}
              </MagneticButton>
            </form>

            {vectorResults && vectorResults.query && (
              <div className="mt-3 space-y-2">
                {vectorResults.matches.length === 0 ? (
                  <p className="text-xs text-[#7c8ba2]">
                    No indexed vector chunks met the similarity threshold. Consider escalating or adding documentation.
                  </p>
                ) : (
                  vectorResults.matches.map((m) => (
                    <div
                      key={m.chunkId}
                      className="rounded-xl border border-white/10 bg-white/[0.03] p-3"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-[#f1f5f9] truncate">
                          {m.docTitle} · {m.heading}
                        </span>
                        <span className="font-mono text-[#dce3ee] tabular shrink-0">
                          sim {m.score.toFixed(2)}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-[#9aa8bd]">
                        {m.text}
                      </p>
                    </div>
                  ))
                )}
              </div>
            )}

            {!vectorResults && retrievalQuery.trim() && retrievalMatches.length > 0 && (
              <div className="mt-3 space-y-2">
                {retrievalMatches.slice(0, 2).map((m) => (
                  <div
                    key={m.chunk.id}
                    className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[#dce3ee] truncate">
                        {m.doc.title} · {m.chunk.heading}
                      </span>
                      <span className="font-mono text-[#7c8ba2] tabular shrink-0">
                        preview {m.score.toFixed(2)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-[#8d9bb2] line-clamp-2">
                      {m.chunk.text}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </TiltGlassCard>

          {/* Active Document Chunk Details */}
          {activeDoc && (
            <TiltGlassCard className="p-6 space-y-4" maxTilt={1}>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.06] pb-4">
                <div className="min-w-0">
                  <div className="text-xs text-[#7c8ba2]">
                    {activeDoc.fileType} · {activeDoc.category} · Updated {activeDoc.updatedAt}
                  </div>
                  <h2 className="mt-1 font-display text-lg font-semibold text-white">
                    {activeDoc.title}
                  </h2>
                  <p className="mt-1 font-mono text-[11px] text-[#75849a] tabular">
                    {activeDoc.fileName} · {activeDoc.chunkCount} chunks ·{' '}
                    {activeDoc.tokenCount} tokens · {activeDoc.recallCount} recalls
                    {activeDoc.embeddingProvider ? ` · ${activeDoc.embeddingProvider}` : ''}
                  </p>
                  {activeDoc.storagePath && (
                    <p className="mt-1 font-mono text-[10px] text-[#6d7d94] truncate">
                      Storage: {activeDoc.storagePath}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={reindexingId === activeDoc.id}
                    onClick={() => void handleReindexClick(activeDoc)}
                    className="chrome-focus inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-[#cbd5e1] hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${reindexingId === activeDoc.id ? 'animate-spin' : ''}`} />
                    {reindexingId === activeDoc.id ? 'Indexing...' : 'Re-index'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteDoc(activeDoc.id)}
                    aria-label={`Delete ${activeDoc.title}`}
                    className="chrome-focus inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-[#fca5a5] hover:bg-white/[0.06]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </button>
                </div>
              </div>

              <div className="space-y-3">
                {activeDoc.chunks.length === 0 ? (
                  <p className="text-sm text-[#8493a9]">
                    No text chunks indexed yet. Upload a text-based file or paste extracted text.
                  </p>
                ) : (
                  activeDoc.chunks.map((chunk) => (
                    <div
                      key={chunk.id}
                      className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-4"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-[#e6ecf5]">
                          Chunk {chunk.index} · {chunk.heading}
                        </span>
                        <span className="font-mono text-[#75849a] tabular">
                          ~{chunk.tokenCount} tok
                          {Array.isArray(chunk.embedding) && chunk.embedding.length > 0
                            ? ` · ${chunk.embedding.length}d vec`
                            : ''}
                        </span>
                      </div>
                      <p className="mt-2 text-sm leading-relaxed text-[#a8b5c8]">
                        {chunk.text}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </TiltGlassCard>
          )}
        </div>
      </div>
    </div>
  );
}
