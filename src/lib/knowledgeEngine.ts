import type {
  KnowledgeCategory,
  KnowledgeChunk,
  KnowledgeDoc,
  KnowledgeDocType,
} from '../types/memoracx';

export interface KnowledgeMatch {
  doc: KnowledgeDoc;
  chunk: KnowledgeChunk;
  score: number;
  matchedTerms: string[];
}

export interface ExtractedDocumentResult {
  fileName: string;
  fileType: KnowledgeDocType;
  sizeBytes: number;
  extractedText: string;
  needsReview: boolean;
  extractionNote: string;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'when', 'where',
  'your', 'about', 'have', 'does', 'did', 'can', 'our', 'are', 'you', 'will',
  'please', 'any', 'into', 'over', 'also', 'just', 'how', 'who', 'was', 'were',
]);

export function detectFileType(fileName: string): KnowledgeDocType {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf')) return 'PDF';
  if (lower.endsWith('.docx') || lower.endsWith('.doc')) return 'DOCX';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'MD';
  return 'TXT';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Lightweight browser-native ZIP entry reader for extracting word/document.xml
 * text from standard uncompressed or deflate-raw DOCX archives.
 */
async function extractDocxText(buffer: ArrayBuffer): Promise<string> {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  let offset = 0;

  while (offset + 30 < bytes.length) {
    // Local file header signature: PK\x03\x04
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const entryName = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen));

    if (entryName === 'word/document.xml' && compSize > 0 && dataStart + compSize <= bytes.length) {
      const slice = bytes.subarray(dataStart, dataStart + compSize);
      let xml = '';
      if (method === 0) {
        xml = new TextDecoder().decode(slice);
      } else if (method === 8 && typeof DecompressionStream !== 'undefined') {
        const ds = new DecompressionStream('deflate-raw');
        const writer = ds.writable.getWriter();
        await writer.write(slice);
        await writer.close();
        xml = await new Response(ds.readable).text();
      }
      if (xml) {
        return xml
          .replace(/<\/w:p>/g, '\n\n')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/[ \t]+/g, ' ')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
      }
    }

    offset = dataStart + compSize;
  }
  return '';
}

/**
 * Best-effort client-side PDF literal text extractor for uncompressed text streams.
 * Scanned/binary-compressed PDFs are flagged "Needs Review" so admins can paste OCR text.
 */
function extractPdfText(buffer: ArrayBuffer): string {
  const raw = new TextDecoder('latin1').decode(new Uint8Array(buffer));
  const fragments: string[] = [];
  const tjMatches = raw.match(/\(([^()\\]{3,}(?:\\.[^()\\]*)*)\)\s*Tj/g) ?? [];
  for (const m of tjMatches) {
    const inner = m.replace(/^\(/, '').replace(/\)\s*Tj$/, '');
    const cleaned = inner.replace(/\\n/g, '\n').replace(/\\([()\\])/g, '$1').trim();
    if (/[a-zA-Z0-9]{2,}/.test(cleaned)) fragments.push(cleaned);
  }
  return fragments.join(' ').replace(/\s+/g, ' ').trim();
}

export async function extractDocumentContent(file: File): Promise<ExtractedDocumentResult> {
  const fileType = detectFileType(file.name);
  const sizeBytes = file.size;

  try {
    if (fileType === 'TXT' || fileType === 'MD') {
      const text = (await file.text()).trim();
      return {
        fileName: file.name,
        fileType,
        sizeBytes,
        extractedText: text,
        needsReview: text.length < 20,
        extractionNote:
          text.length >= 20
            ? `Extracted ${text.length.toLocaleString()} characters directly from ${fileType}.`
            : 'File appears nearly empty; review content before indexing.',
      };
    }

    const buffer = await file.arrayBuffer();
    if (fileType === 'DOCX') {
      const text = await extractDocxText(buffer);
      return {
        fileName: file.name,
        fileType,
        sizeBytes,
        extractedText: text,
        needsReview: text.length < 30,
        extractionNote:
          text.length >= 30
            ? `Extracted ${text.length.toLocaleString()} characters from DOCX XML.`
            : 'Could not fully decode DOCX text in-browser; paste document text to complete indexing.',
      };
    }

    const pdfText = extractPdfText(buffer);
    return {
      fileName: file.name,
      fileType: 'PDF',
      sizeBytes,
      extractedText: pdfText,
      needsReview: pdfText.length < 30,
      extractionNote:
        pdfText.length >= 30
          ? `Extracted ${pdfText.length.toLocaleString()} characters from PDF text layer.`
          : 'PDF appears compressed or scanned. Paste extracted text below for instant indexing.',
    };
  } catch {
    return {
      fileName: file.name,
      fileType,
      sizeBytes,
      extractedText: '',
      needsReview: true,
      extractionNote: 'Binary extraction unavailable; paste text manually to index.',
    };
  }
}

export function chunkDocument(
  docId: string,
  title: string,
  rawText: string,
  maxChunkChars = 420
): { chunks: KnowledgeChunk[]; tokenCount: number; previewText: string } {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return {
      chunks: [],
      tokenCount: 0,
      previewText: 'Pending text extraction or manual review.',
    };
  }

  const blocks = normalized
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  const chunks: KnowledgeChunk[] = [];
  let buffer = '';
  let heading = `${title} · Section 1`;

  const pushChunk = (text: string, label: string) => {
    const clean = text.trim();
    if (!clean) return;
    const index = chunks.length + 1;
    chunks.push({
      id: `${docId}-c${index}`,
      index,
      heading: label,
      text: clean,
      tokenCount: Math.max(12, Math.round(clean.length / 4)),
    });
  };

  for (const block of blocks) {
    const isHeading =
      block.startsWith('#') ||
      (block.length < 72 && !block.endsWith('.') && blocks.length > 1);

    if (isHeading) {
      if (buffer) {
        pushChunk(buffer, heading);
        buffer = '';
      }
      heading = block.replace(/^#+\s*/, '').slice(0, 80);
      continue;
    }

    if ((buffer + '\n\n' + block).length > maxChunkChars && buffer) {
      pushChunk(buffer, heading);
      buffer = block;
      heading = `${title} · Section ${chunks.length + 2}`;
    } else {
      buffer = buffer ? `${buffer}\n\n${block}` : block;
    }
  }

  if (buffer) pushChunk(buffer, heading);

  const tokenCount = chunks.reduce((sum, c) => sum + c.tokenCount, 0);
  const previewText = normalized.replace(/\s+/g, ' ').slice(0, 260);
  return { chunks, tokenCount, previewText };
}

export function retrieveKnowledgeChunks(
  query: string,
  docs: KnowledgeDoc[],
  topK = 3
): KnowledgeMatch[] {
  const terms = Array.from(
    new Set(
      query
        .toLowerCase()
        .split(/[^a-z0-9#_-]+/)
        .filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
    )
  );
  if (terms.length === 0) return [];

  const matches: KnowledgeMatch[] = [];
  for (const doc of docs) {
    if (doc.status !== 'Indexed') continue;
    const titleHay = `${doc.title} ${doc.category}`.toLowerCase();
    for (const chunk of doc.chunks) {
      const headingHay = chunk.heading.toLowerCase();
      const textHay = chunk.text.toLowerCase();
      let score = 0;
      const matchedTerms: string[] = [];

      for (const term of terms) {
        if (headingHay.includes(term)) {
          score += 0.32;
          matchedTerms.push(term);
        } else if (titleHay.includes(term)) {
          score += 0.24;
          matchedTerms.push(term);
        } else if (textHay.includes(term)) {
          score += 0.18;
          matchedTerms.push(term);
        }
      }

      if (score >= 0.18) {
        matches.push({
          doc,
          chunk,
          score: Math.min(0.99, Math.round(score * 100) / 100),
          matchedTerms,
        });
      }
    }
  }

  return matches
    .sort((a, b) => b.score - a.score || b.doc.recallCount - a.doc.recallCount)
    .slice(0, topK);
}

export function buildKnowledgeDocFromInput(input: {
  title: string;
  fileName: string;
  fileType: KnowledgeDocType;
  category: KnowledgeCategory;
  sizeBytes: number;
  rawText: string;
  uploadedBy: string;
  storagePath?: string;
}): KnowledgeDoc {
  const id = `kb-${Date.now()}`;
  const { chunks, tokenCount, previewText } = chunkDocument(
    id,
    input.title,
    input.rawText
  );
  return {
    id,
    title: input.title,
    fileName: input.fileName,
    fileType: input.fileType,
    category: input.category,
    sizeBytes: input.sizeBytes,
    status: chunks.length > 0 ? 'Indexed' : 'Needs Review',
    chunkCount: chunks.length,
    tokenCount,
    previewText,
    chunks,
    storagePath: input.storagePath,
    uploadedBy: input.uploadedBy,
    updatedAt: 'Just now',
    recallCount: 0,
  };
}

export function downloadReportFile(
  filename: string,
  content: string,
  mimeType: string
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
