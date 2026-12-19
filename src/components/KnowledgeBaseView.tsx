import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  Eye,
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
  KnowledgeProcessingStatus,
} from '../types/memoracx';
import { formatBytes } from '../lib/knowledgeEngine';
import {
  checkKnowledgeDocStatus,
  fetchKnowledgeDocPreview,
  indexKnowledgeDocument,
  searchKnowledgeVectorIndex,
  uploadKnowledgeFileMultipart,
  type KbDocPreviewResult,
  type KbVectorSearchMatch,
} from '../lib/aiClient';
import { MagneticButton, TiltGlassCard } from './MotionPrimitives';

interface KnowledgeBaseViewProps {
  docs: KnowledgeDoc[];
  loading?: boolean;
  adminEmail?: string | null;
  onAddDoc: (doc: KnowledgeDoc) => Promise<void> | void;
  onUpdateDocStatus: (
    docId: string,
    updates: Partial<KnowledgeDoc>
  ) => Promise<void> | void;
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

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_UPLOAD_EXT = /\.(pdf|docx|txt)$/i;

function getEffectiveStatus(doc: KnowledgeDoc): KnowledgeProcessingStatus {
  if (doc.processingStatus) return doc.processingStatus;
  if (doc.status === 'Processing') return 'Processing';
  if (doc.status === 'Needs Review') return 'Failed';
  return 'Ready';
}

function statusTextClass(status: KnowledgeProcessingStatus): string {
  switch (status) {
    case 'Ready':
      return 'text-[#86efac]';
    case 'Processing':
    case 'Pending':
      return 'text-[#fcd34d]';
    case 'Failed':
      return 'text-[#fca5a5]';
  }
}

export function KnowledgeBaseView({
  docs,
  loading = false,
  adminEmail,
  onAddDoc,
  onUpdateDocStatus,
  onReindexDoc,
  onDeleteDoc,
  onLogKbRetrieval,
}: KnowledgeBaseViewProps) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'All' | KnowledgeCategory>('All');
  const [selectedId, setSelectedId] = useState<string>(docs[0]?.id ?? '');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  // Search tester state
  const [retrievalQuery, setRetrievalQuery] = useState('');
  const [vectorSearching, setVectorSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [vectorResults, setVectorResults] = useState<{
    query: string;
    matches: KbVectorSearchMatch[];
    provider: string;
    searchMode?: string;
    bankId?: string;
    latencyMs: number;
    warning?: string;
  } | null>(null);

  // Multipart upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftCategory, setDraftCategory] = useState<KnowledgeCategory>('Policies');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  // Inspector action states
  const [checkingStatusId, setCheckingStatusId] = useState<string | null>(null);
  const [reindexingId, setReindexingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState<KbDocPreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pollingBusyRef = useRef(false);

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter((d) => {
      if (category !== 'All' && d.category !== category) return false;
      if (!q) return true;
      return (
        d.title.toLowerCase().includes(q) ||
        d.fileName.toLowerCase().includes(q) ||
        d.category.toLowerCase().includes(q) ||
        (d.bankId || '').toLowerCase().includes(q) ||
        d.previewText.toLowerCase().includes(q)
      );
    });
  }, [docs, search, category]);

  const activeDoc =
    filteredDocs.find((d) => d.id === selectedId) ?? filteredDocs[0] ?? null;

  const stats = useMemo(() => {
    let readyCount = 0;
    let pendingCount = 0;
    let failedCount = 0;
    let indexedChunks = 0;
    let totalTokens = 0;
    let totalRecalls = 0;
    for (const d of docs) {
      const st = getEffectiveStatus(d);
      if (st === 'Ready') readyCount += 1;
      else if (st === 'Failed') failedCount += 1;
      else pendingCount += 1;
      indexedChunks += d.chunkCount;
      totalTokens += d.tokenCount;
      totalRecalls += d.recallCount;
    }
    return {
      totalDocs: docs.length,
      readyCount,
      pendingCount,
      failedCount,
      indexedChunks,
      totalTokens,
      totalRecalls,
    };
  }, [docs]);

  const handleCheckStatus = useCallback(
    async (doc: KnowledgeDoc) => {
      setCheckingStatusId(doc.id);
      try {
        const res = await checkKnowledgeDocStatus(doc.id, {
          hindsightDocId: doc.hindsightDocId,
          operationId: doc.operationId,
        });
        await onUpdateDocStatus(doc.id, {
          processingStatus: res.processingStatus,
          processingError: res.processingError,
          status:
            res.processingStatus === 'Ready'
              ? 'Indexed'
              : res.processingStatus === 'Failed'
                ? 'Needs Review'
                : 'Processing',
          ...(res.previewText ? { previewText: res.previewText } : {}),
        });
      } catch {
        // Leave current status intact on transient network failure
      } finally {
        setCheckingStatusId(null);
      }
    },
    [onUpdateDocStatus]
  );

  // Auto-poll every 5s while any document is Pending or Processing
  useEffect(() => {
    const pendingDocs = docs.filter((d) => {
      const st = getEffectiveStatus(d);
      return st === 'Pending' || st === 'Processing';
    });
    if (pendingDocs.length === 0) return;

    const timer = window.setInterval(() => {
      if (pollingBusyRef.current) return;
      pollingBusyRef.current = true;
      void Promise.allSettled(
        pendingDocs.slice(0, 5).map((d) => handleCheckStatus(d))
      ).finally(() => {
        pollingBusyRef.current = false;
      });
    }, 5000);

    return () => window.clearInterval(timer);
  }, [docs, handleCheckStatus]);

  // Reset inline confirmation and preview when switching selected document
  useEffect(() => {
    setConfirmDeleteId(null);
    setPreviewOpen(false);
    setPreviewData(null);
    setPreviewError(null);
  }, [activeDoc?.id]);

  const handleFileChosen = (file: File) => {
    setUploadError(null);
    setUploadProgress(0);
    if (!ALLOWED_UPLOAD_EXT.test(file.name)) {
      setSelectedFile(null);
      setUploadError('Unsupported file format. Only PDF, DOCX, and TXT files are permitted.');
      return;
    }
    if (file.size <= 0) {
      setSelectedFile(null);
      setUploadError('Selected file is empty (0 bytes).');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setSelectedFile(null);
      setUploadError('File exceeds the maximum allowed size of 10 MB.');
      return;
    }
    setSelectedFile(file);
    if (!draftTitle.trim()) {
      setDraftTitle(
        file.name
          .replace(/\.(pdf|docx|txt)$/i, '')
          .replace(/[-_]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/\b\w/g, (ch) => ch.toUpperCase())
      );
    }
  };

  const resetUploadComposer = () => {
    setSelectedFile(null);
    setDraftTitle('');
    setDraftCategory('Policies');
    setUploadError(null);
    setUploadProgress(0);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSubmitUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || uploading) {
      if (!selectedFile) {
        setUploadError('Please select a PDF, DOCX, or TXT file to upload.');
      }
      return;
    }

    setUploading(true);
    setUploadError(null);
    setUploadProgress(5);
    try {
      const result = await uploadKnowledgeFileMultipart(
        selectedFile,
        {
          title: draftTitle.trim(),
          category: draftCategory,
        },
        (pct) => setUploadProgress(pct)
      );

      const legacyStatus: KnowledgeDoc['status'] =
        result.processingStatus === 'Ready'
          ? 'Indexed'
          : result.processingStatus === 'Failed'
            ? 'Needs Review'
            : 'Processing';

      const newDoc: KnowledgeDoc = {
        id: result.docId,
        title: result.title,
        fileName: result.originalFileName,
        fileType: result.fileType,
        category: result.category,
        sizeBytes: result.sizeBytes,
        status: legacyStatus,
        processingStatus: result.processingStatus,
        processingError: result.processingError,
        chunkCount: result.chunkCount,
        tokenCount: result.tokenCount,
        previewText: result.previewText,
        chunks: result.chunks,
        storageKey: result.storageKey,
        orgId: result.orgId,
        bankId: result.bankId,
        hindsightDocId: result.hindsightDocId,
        operationId: result.operationId,
        uploaderId: result.uploaderId,
        mimeType: result.mimeType,
        ingestMode: result.ingestMode,
        embeddingProvider: result.embeddingProvider,
        uploadedBy: adminEmail || result.uploaderId || 'admin',
        updatedAt: 'Just now',
        recallCount: 0,
      };

      await onAddDoc(newDoc);
      setSelectedId(newDoc.id);
      resetUploadComposer();
      setUploadOpen(false);
    } catch (err) {
      setUploadProgress(0);
      setUploadError(
        err instanceof Error ? err.message : 'Document upload failed. Please try again.'
      );
    } finally {
      setUploading(false);
    }
  };

  const handleRunVectorSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = retrievalQuery.trim();
    if (!q) return;
    setVectorSearching(true);
    setSearchError(null);
    try {
      const res = await searchKnowledgeVectorIndex(q, docs, 5);
      setVectorResults({
        query: q,
        matches: res.matches.map((m) => ({
          ...m,
          text: m.text ?? m.excerpt ?? '',
        })),
        provider: res.embeddingProvider ?? 'server-index',
        searchMode: res.searchMode,
        bankId: res.bankId,
        latencyMs: res.latencyMs ?? 0,
        warning: res.warning,
      });
      onLogKbRetrieval?.(
        q,
        res.matches.length,
        res.latencyMs ?? 0,
        res.embeddingProvider ?? 'server-index'
      );
    } catch (err) {
      setVectorResults(null);
      setSearchError(
        err instanceof Error ? err.message : 'Unable to search organization knowledge bank.'
      );
    } finally {
      setVectorSearching(false);
    }
  };

  const handleOpenPreview = async (doc: KnowledgeDoc) => {
    if (previewOpen) {
      setPreviewOpen(false);
      return;
    }
    setPreviewOpen(true);
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await fetchKnowledgeDocPreview(doc.id, doc.hindsightDocId);
      setPreviewData(res);
    } catch (err) {
      if (doc.chunks.length > 0 || doc.previewText) {
        setPreviewData({
          docId: doc.id,
          bankId: doc.bankId || '',
          processingStatus: getEffectiveStatus(doc),
          previewText: doc.previewText,
          passages: doc.chunks.map((c) => ({
            text: c.text,
            page: c.page,
            section: c.section || c.heading,
          })),
        });
      } else {
        setPreviewError(
          err instanceof Error ? err.message : 'Preview is not available for this document.'
        );
      }
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleReindexClick = async (doc: KnowledgeDoc) => {
    setReindexingId(doc.id);
    try {
      const combinedText =
        doc.chunks.map((c) => `${c.heading}\n\n${c.text}`).join('\n\n') || doc.previewText;
      if (combinedText.trim()) {
        const indexed = await indexKnowledgeDocument({
          docId: doc.id,
          title: doc.title,
          category: doc.category,
          text: combinedText,
        });
        await onReindexDoc(doc.id, {
          status: indexed.chunks.length > 0 ? 'Indexed' : 'Needs Review',
          processingStatus: indexed.chunks.length > 0 ? 'Ready' : 'Failed',
          processingError: undefined,
          chunkCount: indexed.chunkCount,
          tokenCount: indexed.tokenCount,
          chunks: indexed.chunks,
          embeddingProvider: indexed.embeddingProvider,
        });
        return;
      }
      await onReindexDoc(doc.id);
    } catch {
      await onUpdateDocStatus(doc.id, {
        processingStatus: 'Failed',
        status: 'Needs Review',
        processingError: 'Re-indexing failed. Verify the document contains extractable text.',
      });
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
          <p className="mt-1 text-sm text-[#8d9bb2] tabular">
            {stats.totalDocs} documents · {stats.readyCount} ready
            {stats.pendingCount > 0 ? ` · ${stats.pendingCount} processing` : ''}
            {stats.failedCount > 0 ? ` · ${stats.failedCount} failed` : ''} ·{' '}
            {stats.indexedChunks} indexed passages · {stats.totalTokens.toLocaleString()} tokens ·{' '}
            {stats.totalRecalls} retrievals
          </p>
        </div>

        <MagneticButton
          variant="chrome"
          onClick={() => {
            setUploadError(null);
            setUploadOpen((p) => !p);
          }}
          className="rounded-lg self-start sm:self-auto"
        >
          <Upload className="h-4 w-4" />
          Upload document
        </MagneticButton>
      </div>

      {/* Multipart Upload Composer */}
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
                  Upload company document
                </h2>
                <p className="mt-0.5 text-xs text-[#7c8ba2]">
                  Validated server-side via multipart upload (PDF, DOCX, or TXT · max 10 MB). Stored
                  under your organization&apos;s isolated knowledge bank.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!uploading) {
                    resetUploadComposer();
                    setUploadOpen(false);
                  }
                }}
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
                if (!uploading) setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                if (uploading) return;
                const f = e.dataTransfer.files?.[0];
                if (f) handleFileChosen(f);
              }}
              onClick={() => {
                if (!uploading) fileInputRef.current?.click();
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (!uploading && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`cursor-pointer rounded-xl border border-dashed px-5 py-7 text-center transition-colors ${
                dragActive
                  ? 'border-white/40 bg-white/[0.07]'
                  : 'border-white/[0.14] bg-white/[0.02] hover:border-white/25 hover:bg-white/[0.04]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFileChosen(f);
                }}
              />
              <Upload className="mx-auto h-5 w-5 text-[#cbd5e1]" />
              <p className="mt-2 text-sm text-[#e6ecf5]">
                {selectedFile
                  ? `${selectedFile.name} · ${formatBytes(selectedFile.size)}`
                  : 'Drop a PDF, DOCX, or TXT file here, or click to browse'}
              </p>
              <p className="mt-1 text-xs text-[#7c8ba2]">
                File signature, MIME type, size limit, and document structure are verified before
                ingestion. Original filenames are never used as storage paths.
              </p>
            </div>

            {uploadError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-[#f87171]/35 bg-[#f87171]/10 px-3.5 py-2.5 text-xs text-[#fecaca]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#f87171]" />
                <span>{uploadError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <label className="space-y-1.5 text-xs text-[#9aa8bd] sm:col-span-2">
                <span>Document title</span>
                <input
                  required
                  disabled={uploading}
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  placeholder="e.g. Enterprise Return & Refund SLA"
                  className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white placeholder:text-[#66758c] disabled:opacity-60"
                />
              </label>

              <label className="space-y-1.5 text-xs text-[#9aa8bd]">
                <span>Category</span>
                <select
                  disabled={uploading}
                  value={draftCategory}
                  onChange={(e) => setDraftCategory(e.target.value as KnowledgeCategory)}
                  className="chrome-focus w-full rounded-lg border border-white/10 bg-[#0b0e15] px-3 py-2 text-sm text-white disabled:opacity-60"
                >
                  <option value="Policies">Policies</option>
                  <option value="Billing">Billing</option>
                  <option value="Product">Product</option>
                  <option value="Technical">Technical</option>
                  <option value="FAQ">FAQ</option>
                </select>
              </label>
            </div>

            {uploading && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-[#9aa8bd] tabular">
                  <span>
                    {uploadProgress < 100
                      ? 'Uploading file to server...'
                      : 'Validating & ingesting into knowledge bank...'}
                  </span>
                  <span className="font-mono text-[#e2e8f0]">{uploadProgress}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${uploadProgress}%` }}
                    transition={{ ease: 'easeOut', duration: 0.2 }}
                    className="h-full chrome-surface"
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-3">
              <button
                type="button"
                disabled={uploading}
                onClick={() => {
                  resetUploadComposer();
                  setUploadOpen(false);
                }}
                className="chrome-focus rounded-lg px-4 py-2 text-sm text-[#9aa8bd] hover:text-white disabled:opacity-50"
              >
                Cancel
              </button>
              <MagneticButton
                type="submit"
                variant="chrome"
                disabled={uploading || !selectedFile || !draftTitle.trim()}
                className="rounded-lg"
              >
                {uploading ? 'Uploading & validating...' : 'Upload & ingest'}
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

      {/* Split Desktop View: Document List + Retrieval Tester & Inspector */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
        <div className="lg:col-span-5 space-y-3">
          {loading ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="glass-panel rounded-2xl p-4 animate-pulse space-y-2.5"
                >
                  <div className="h-3 w-36 rounded bg-white/[0.07]" />
                  <div className="h-4 w-3/4 rounded bg-white/[0.1]" />
                  <div className="h-3 w-full rounded bg-white/[0.05]" />
                </div>
              ))}
            </div>
          ) : filteredDocs.length === 0 ? (
            <TiltGlassCard className="p-8 text-center space-y-2" interactive={false}>
              <FileText className="mx-auto h-6 w-6 text-[#64748b]" />
              <p className="text-sm font-medium text-[#dce3ee]">
                {docs.length === 0 ? 'No knowledge documents uploaded yet' : 'No matching documents'}
              </p>
              <p className="text-xs text-[#7c8ba2]">
                {docs.length === 0
                  ? 'Upload PDF, DOCX, or TXT company docs to ground AI support responses.'
                  : 'Try adjusting your search term or category filter.'}
              </p>
            </TiltGlassCard>
          ) : (
            filteredDocs.map((doc) => {
              const selected = activeDoc?.id === doc.id;
              const procStatus = getEffectiveStatus(doc);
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
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#7c8ba2]">
                          <span className="font-mono text-[#dce3ee]">{doc.fileType}</span>
                          <span aria-hidden="true">·</span>
                          <span>{doc.category}</span>
                          <span aria-hidden="true">·</span>
                          <span className={`font-medium ${statusTextClass(procStatus)}`}>
                            {procStatus}
                          </span>
                        </div>
                        <h3 className="mt-1.5 font-display text-[15px] font-semibold text-[#f1f5f9] truncate">
                          {doc.title}
                        </h3>
                        <p className="mt-1 text-xs text-[#8896ab] line-clamp-2">
                          {doc.processingError || doc.previewText || 'Awaiting extraction preview.'}
                        </p>
                      </div>
                      <FileText className="h-4 w-4 shrink-0 text-[#7c8ba2]" />
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5 font-mono text-[11px] text-[#75849a] tabular">
                      <span className="truncate">{doc.fileName}</span>
                      <span className="whitespace-nowrap shrink-0">
                        {doc.chunkCount} passages · {formatBytes(doc.sizeBytes)}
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
          {/* Knowledge Bank Search Tester */}
          <TiltGlassCard className="p-5" maxTilt={1}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <BookOpen className="h-4 w-4 text-[#cbd5e1]" />
                Knowledge retrieval tester
              </div>
              {vectorResults && (
                <span className="font-mono text-[11px] text-[#7c8ba2] tabular">
                  {vectorResults.searchMode || vectorResults.provider} · {vectorResults.latencyMs}ms
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-[#7c8ba2]">
              Searches only <span className="text-[#86efac]">Ready</span> documents scoped to your
              organization&apos;s knowledge bank.
            </p>
            <form onSubmit={handleRunVectorSearch} className="mt-3 flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#738299]" />
                <input
                  value={retrievalQuery}
                  onChange={(e) => setRetrievalQuery(e.target.value)}
                  placeholder="Test a customer question against Ready documents..."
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

            {searchError && (
              <div
                role="alert"
                className="mt-3 flex items-center gap-2 rounded-lg border border-[#f87171]/35 bg-[#f87171]/10 px-3 py-2 text-xs text-[#fecaca]"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#f87171]" />
                <span>{searchError}</span>
              </div>
            )}

            {vectorResults && (
              <div className="mt-3 space-y-2">
                {vectorResults.warning && (
                  <p className="text-[11px] text-[#fcd34d]">{vectorResults.warning}</p>
                )}
                {vectorResults.matches.length === 0 ? (
                  <p className="text-xs text-[#7c8ba2]">
                    No Ready document passages matched this query. Unsupported questions will defer
                    to a human specialist.
                  </p>
                ) : (
                  vectorResults.matches.map((m, idx) => (
                    <div
                      key={m.chunkId || `${m.docId}-${idx}`}
                      className="rounded-xl border border-white/10 bg-white/[0.03] p-3"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-[#f1f5f9] truncate">
                          {m.docTitle}
                          {m.reference || m.heading
                            ? ` · ${m.reference || m.heading}`
                            : ''}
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
          </TiltGlassCard>

          {/* Active Document Inspector */}
          {activeDoc && (() => {
            const procStatus = getEffectiveStatus(activeDoc);
            const isConfirmingDelete = confirmDeleteId === activeDoc.id;
            const isPendingOrProcessing =
              procStatus === 'Pending' || procStatus === 'Processing';
            return (
              <TiltGlassCard className="p-6 space-y-4" maxTilt={1}>
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.06] pb-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#7c8ba2]">
                      <span>{activeDoc.fileType}</span>
                      <span aria-hidden="true">·</span>
                      <span>{activeDoc.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className={`font-medium ${statusTextClass(procStatus)}`}>
                        {procStatus}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Updated {activeDoc.updatedAt}</span>
                    </div>
                    <h2 className="mt-1 font-display text-lg font-semibold text-white">
                      {activeDoc.title}
                    </h2>
                    <p className="mt-1 font-mono text-[11px] text-[#75849a] tabular">
                      {activeDoc.fileName} · {activeDoc.chunkCount} passages ·{' '}
                      {activeDoc.tokenCount} tokens · {activeDoc.recallCount} recalls
                      {activeDoc.ingestMode ? ` · ${activeDoc.ingestMode}` : ''}
                    </p>
                    <div className="mt-2 space-y-0.5 font-mono text-[10px] text-[#6d7d94] break-all">
                      {activeDoc.bankId && <p>Bank ID: {activeDoc.bankId}</p>}
                      {activeDoc.orgId && <p>Org ID: {activeDoc.orgId}</p>}
                      {activeDoc.storageKey && <p>Storage Key: {activeDoc.storageKey}</p>}
                      {activeDoc.hindsightDocId && (
                        <p>Hindsight Doc ID: {activeDoc.hindsightDocId}</p>
                      )}
                      {activeDoc.operationId && <p>Operation ID: {activeDoc.operationId}</p>}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={checkingStatusId === activeDoc.id}
                      onClick={() => void handleCheckStatus(activeDoc)}
                      className="chrome-focus inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-[#cbd5e1] hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          checkingStatusId === activeDoc.id || isPendingOrProcessing
                            ? 'animate-spin'
                            : ''
                        }`}
                      />
                      Check status
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleOpenPreview(activeDoc)}
                      className="chrome-focus inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-[#cbd5e1] hover:bg-white/[0.06] hover:text-white"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {previewOpen ? 'Hide preview' : 'Preview'}
                    </button>

                    {activeDoc.chunks.length > 0 && (
                      <button
                        type="button"
                        disabled={reindexingId === activeDoc.id}
                        onClick={() => void handleReindexClick(activeDoc)}
                        className="chrome-focus inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-[#cbd5e1] hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${
                            reindexingId === activeDoc.id ? 'animate-spin' : ''
                          }`}
                        />
                        {reindexingId === activeDoc.id ? 'Indexing...' : 'Re-index'}
                      </button>
                    )}

                    {isConfirmingDelete ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteDoc(activeDoc.id);
                            setConfirmDeleteId(null);
                          }}
                          className="chrome-focus inline-flex items-center gap-1 rounded-lg border border-[#f87171]/50 bg-[#f87171]/20 px-2.5 py-1.5 text-xs font-medium text-[#fecaca] hover:bg-[#f87171]/30"
                        >
                          <Check className="h-3.5 w-3.5" />
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="chrome-focus rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-[#9aa8bd] hover:text-white"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(activeDoc.id)}
                        aria-label={`Delete ${activeDoc.title}`}
                        className="chrome-focus inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-[#fca5a5] hover:bg-white/[0.06]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </button>
                    )}
                  </div>
                </div>

                {activeDoc.processingError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-xl border border-[#f87171]/35 bg-[#f87171]/10 px-3.5 py-2.5 text-xs text-[#fecaca]"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#f87171]" />
                    <span>{activeDoc.processingError}</span>
                  </div>
                )}

                {isPendingOrProcessing && (
                  <div className="rounded-xl border border-[#fcd34d]/25 bg-[#fcd34d]/10 px-3.5 py-2.5 text-xs text-[#fde68a]">
                    This document is currently <span className="font-semibold">{procStatus}</span>{' '}
                    and is excluded from AI retrieval until indexing reaches Ready.
                  </div>
                )}

                {/* Safe Extracted Preview Panel */}
                <AnimatePresence>
                  {previewOpen && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      className="overflow-hidden"
                    >
                      <div className="rounded-xl border border-white/10 bg-[#07090e]/80 p-4 space-y-2.5">
                        <div className="flex items-center justify-between text-xs text-[#9aa8bd]">
                          <span className="font-medium text-white">Document preview</span>
                          <span className="font-mono">Safe text render</span>
                        </div>
                        {previewLoading ? (
                          <p className="text-xs text-[#7c8ba2]">Loading passages...</p>
                        ) : previewError ? (
                          <p className="text-xs text-[#fca5a5]">{previewError}</p>
                        ) : previewData && previewData.passages.length > 0 ? (
                          <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
                            {previewData.passages.map((p, idx) => (
                              <div
                                key={idx}
                                className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-3"
                              >
                                <p className="font-mono text-[10px] text-[#7c8ba2]">
                                  {p.page
                                    ? `Page ${p.page}${p.section && !p.section.toLowerCase().startsWith('page ') ? ` · ${p.section}` : ''}`
                                    : p.section || `Passage ${idx + 1}`}
                                </p>
                                <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-[#cbd5e1]">
                                  {p.text}
                                </p>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-[#7c8ba2]">
                            {previewData?.previewText || 'No extracted text available yet.'}
                          </p>
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Indexed Passages */}
                <div className="space-y-3">
                  {activeDoc.chunks.length === 0 ? (
                    <p className="text-sm text-[#8493a9]">
                      {procStatus === 'Failed'
                        ? 'No passages were indexed because processing failed.'
                        : activeDoc.ingestMode === 'hindsight-kb'
                          ? 'Managed directly by Hindsight Knowledge Bank. Use Preview or the search tester above to inspect indexed passages.'
                          : 'No text passages indexed yet.'}
                    </p>
                  ) : (
                    activeDoc.chunks.map((chunk) => (
                      <div
                        key={chunk.id}
                        className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-4"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-[#e6ecf5]">
                            Passage {chunk.index} ·{' '}
                            {chunk.page
                              ? `Page ${chunk.page}`
                              : chunk.section || chunk.heading}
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
            );
          })()}
        </div>
      </div>
    </div>
  );
}
