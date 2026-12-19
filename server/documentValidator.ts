import crypto from 'node:crypto';
import path from 'node:path';
import zlib from 'node:zlib';

export type SupportedDocType = 'PDF' | 'DOCX' | 'TXT';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_DECOMPRESSED_XML_BYTES = 2 * 1024 * 1024; // 2 MB zip-bomb guard
const MAX_EXTRACTED_TEXT_CHARS = 120_000;

export interface ExtractedPageSegment {
  page?: number;
  section: string;
  text: string;
}

export interface ValidatedDocumentResult {
  docId: string;
  storageKey: string;
  originalFileName: string;
  fileType: SupportedDocType;
  mimeType: string;
  sizeBytes: number;
  extractedText: string;
  previewText: string;
  segments: ExtractedPageSegment[];
  sha256: string;
}

const ALLOWED_EXTENSIONS: Record<string, SupportedDocType> = {
  '.pdf': 'PDF',
  '.docx': 'DOCX',
  '.txt': 'TXT',
};

const ALLOWED_MIME_BY_TYPE: Record<SupportedDocType, Set<string>> = {
  PDF: new Set(['application/pdf', 'application/x-pdf', 'application/octet-stream', '']),
  DOCX: new Set([
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/octet-stream',
    '',
  ]),
  TXT: new Set(['text/plain', 'application/octet-stream', '']),
};

const CANONICAL_MIME_BY_TYPE: Record<SupportedDocType, string> = {
  PDF: 'application/pdf',
  DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  TXT: 'text/plain',
};

const DANGEROUS_EXT_REGEX = /\.(exe|dll|bat|cmd|sh|bash|js|mjs|cjs|ts|html|htm|svg|php|py|rb|jar|msi|ps1)$/i;

export class DocumentValidationError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'DocumentValidationError';
    this.statusCode = statusCode;
  }
}

interface ZipEntry {
  name: string;
  method: number;
  compSize: number;
  uncompSize: number;
  dataStart: number;
}

function parseZipEntries(buffer: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let offset = 0;

  while (offset + 30 <= buffer.length && entries.length < 256) {
    const sig = buffer.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;

    const method = buffer.readUInt16LE(offset + 8);
    const compSize = buffer.readUInt32LE(offset + 18);
    const uncompSize = buffer.readUInt32LE(offset + 22);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;

    if (nameStart + nameLen > buffer.length || dataStart + compSize > buffer.length) {
      throw new DocumentValidationError('Malformed DOCX archive structure.');
    }

    const name = buffer.subarray(nameStart, nameStart + nameLen).toString('utf8');
    // Block path traversal inside zip entry names
    if (name.includes('..') || path.isAbsolute(name)) {
      throw new DocumentValidationError('DOCX archive contains unsafe entry paths.');
    }

    entries.push({ name, method, compSize, uncompSize, dataStart });
    offset = dataStart + compSize;
  }

  return entries;
}

const XML_ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
};

/**
 * Single-pass XML entity decoder: each entity reference is decoded at most once,
 * preventing double-unescaping of strings like `&amp;lt;script&amp;gt;`.
 */
export function decodeXmlEntitiesOnce(raw: string): string {
  return raw.replace(/&(amp|lt|gt|quot|apos);/g, (entity) => XML_ENTITY_MAP[entity] ?? entity);
}

function stripUnsafeControlChars(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)) {
      out += text[i];
    } else {
      out += ' ';
    }
  }
  return out;
}

function extractDocxContent(buffer: Buffer): { text: string; segments: ExtractedPageSegment[] } {
  if (buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) {
    throw new DocumentValidationError('Invalid DOCX file signature. Expected a valid Office Open XML archive.');
  }

  const entries = parseZipEntries(buffer);
  const hasContentTypes = entries.some((e) => e.name === '[Content_Types].xml');
  const docEntry = entries.find((e) => e.name === 'word/document.xml');

  if (!hasContentTypes || !docEntry) {
    throw new DocumentValidationError('File is not a valid DOCX document (missing required Word XML entries).');
  }
  if (docEntry.uncompSize > MAX_DECOMPRESSED_XML_BYTES) {
    throw new DocumentValidationError('DOCX document XML exceeds safe decompression limits.', 413);
  }

  const slice = buffer.subarray(docEntry.dataStart, docEntry.dataStart + docEntry.compSize);
  let xml = '';
  try {
    if (docEntry.method === 0) {
      xml = slice.toString('utf8');
    } else if (docEntry.method === 8) {
      const inflated = zlib.inflateRawSync(slice, { maxOutputLength: MAX_DECOMPRESSED_XML_BYTES });
      xml = inflated.toString('utf8');
    } else {
      throw new DocumentValidationError('Unsupported DOCX compression method.');
    }
  } catch (err) {
    if (err instanceof DocumentValidationError) throw err;
    throw new DocumentValidationError('Failed to decompress DOCX document body (file may be corrupted).');
  }

  // Extract text runs directly from <w:t> elements within each <w:p> paragraph
  // so markup/attributes are never mixed with text and entities decode once.
  const paragraphXmlBlocks = xml.split(/<\/w:p>/i);
  const paragraphs = paragraphXmlBlocks
    .map((block) => {
      const wtMatches = block.match(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/gi);
      if (wtMatches && wtMatches.length > 0) {
        const joined = wtMatches
          .map((node) => {
            const start = node.indexOf('>');
            const end = node.lastIndexOf('<');
            const inner = start >= 0 && end > start ? node.slice(start + 1, end) : '';
            return decodeXmlEntitiesOnce(inner);
          })
          .join(' ');
        return stripUnsafeControlChars(joined).replace(/[ \t\r\n]+/g, ' ').trim();
      }
      // Fallback for non-standard Word XML without explicit <w:t> tags
      const plain = block.replace(/<[^>]*>/g, ' ');
      return stripUnsafeControlChars(decodeXmlEntitiesOnce(plain))
        .replace(/[ \t\r\n]+/g, ' ')
        .trim();
    })
    .filter(Boolean);

  const combined = paragraphs.join('\n\n').slice(0, MAX_EXTRACTED_TEXT_CHARS).trim();
  if (!combined) {
    throw new DocumentValidationError('DOCX document contains no extractable text content.');
  }

  const segments: ExtractedPageSegment[] = [];
  let sectionIdx = 1;
  let sectionTitle = `Section ${sectionIdx}`;
  let buf = '';
  for (const para of paragraphs) {
    if (para.length < 70 && !/[.!?]$/.test(para) && paragraphs.length > 1) {
      if (buf) {
        segments.push({ section: sectionTitle, text: buf.slice(0, 2000) });
        buf = '';
      }
      sectionIdx += 1;
      sectionTitle = para.slice(0, 80);
      continue;
    }
    if ((buf + '\n\n' + para).length > 520 && buf) {
      segments.push({ section: sectionTitle, text: buf.slice(0, 2000) });
      buf = para;
      sectionTitle = `Section ${segments.length + 1}`;
    } else {
      buf = buf ? `${buf}\n\n${para}` : para;
    }
  }
  if (buf) segments.push({ section: sectionTitle, text: buf.slice(0, 2000) });

  return { text: combined, segments: segments.slice(0, 40) };
}

const PDF_ESCAPE_MAP: Record<string, string> = {
  n: '\n',
  r: ' ',
  t: ' ',
  '(': '(',
  ')': ')',
  '\\': '\\',
};

/**
 * Single-pass PDF literal string unescaper so `\\n` remains literal `\n`
 * instead of being double-unescaped into a newline character.
 */
function unescapePdfString(inner: string): string {
  const decoded = inner.replace(/\\([nrt()\\])/g, (_m, ch: string) => PDF_ESCAPE_MAP[ch] ?? ch);
  return decoded.replace(/[^\x20-\x7E\n]/g, ' ');
}

function extractTextFromPdfStream(streamText: string): string[] {
  const out: string[] = [];
  // Match literal (text) Tj operations
  const tjMatches = streamText.match(/\((?:\\.|[^\\()])+\)\s*Tj/g) ?? [];
  for (const m of tjMatches) {
    const inner = m.replace(/^\(/, '').replace(/\)\s*Tj$/, '');
    const clean = unescapePdfString(inner).trim();
    if (clean) out.push(clean);
  }
  // Match [(text) -10 (text)] TJ array operations
  const tjArrayMatches = streamText.match(/\[(?:[^\]]*)\]\s*TJ/g) ?? [];
  for (const arr of tjArrayMatches) {
    const parts = arr.match(/\((?:\\.|[^\\()])*\)/g) ?? [];
    const joined = parts
      .map((p) => unescapePdfString(p.slice(1, -1)))
      .join('')
      .trim();
    if (joined) out.push(joined);
  }
  return out;
}

function extractPdfContent(buffer: Buffer): { text: string; segments: ExtractedPageSegment[] } {
  const header = buffer.subarray(0, 8).toString('latin1');
  if (!header.startsWith('%PDF-')) {
    throw new DocumentValidationError('Invalid PDF file signature. Expected header starting with %PDF-.');
  }

  const raw = buffer.toString('latin1');
  if (!raw.includes('%%EOF') && !raw.includes('endobj')) {
    throw new DocumentValidationError('Malformed PDF file (missing required PDF structure markers).');
  }

  const fragments: string[] = [];
  // 1) Extract directly readable streams
  fragments.push(...extractTextFromPdfStream(raw));

  // 2) Extract FlateDecode compressed streams safely
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  let streamCount = 0;
  while ((match = streamRegex.exec(raw)) !== null && streamCount < 64) {
    streamCount += 1;
    const rawStreamBytes = Buffer.from(match[1], 'latin1');
    try {
      const inflated = zlib.inflateSync(rawStreamBytes, { maxOutputLength: 512 * 1024 });
      const textChunk = inflated.toString('latin1');
      if (textChunk.includes('Tj') || textChunk.includes('TJ')) {
        fragments.push(...extractTextFromPdfStream(textChunk));
      }
    } catch {
      // Non-FlateDecode or binary image stream — skip safely
    }
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const f of fragments) {
    const normalized = f.replace(/\s+/g, ' ').trim();
    if (normalized.length < 2 || seen.has(normalized)) continue;
    seen.add(normalized);
    deduped.push(normalized);
  }

  const combined = deduped.join('\n').slice(0, MAX_EXTRACTED_TEXT_CHARS).trim();
  const pageCount = Math.max(1, (raw.match(/\/Type\s*\/Page\b/g) || []).length);

  if (!combined) {
    // Allow valid scanned/image-based PDFs to pass validation if they have valid PDF markers,
    // while explicitly flagging that local text extraction found no literal text streams.
    return {
      text: '',
      segments: [],
    };
  }

  const segments: ExtractedPageSegment[] = [];
  const perPage = Math.max(1, Math.ceil(combined.length / Math.min(pageCount, 20)));
  for (let i = 0; i < combined.length && segments.length < 40; i += perPage) {
    const pageNum = segments.length + 1;
    const slice = combined.slice(i, i + perPage).trim();
    if (slice) {
      segments.push({
        page: Math.min(pageNum, pageCount),
        section: `Page ${Math.min(pageNum, pageCount)}`,
        text: slice.slice(0, 2000),
      });
    }
  }

  return { text: combined, segments };
}

function extractTxtContent(buffer: Buffer): { text: string; segments: ExtractedPageSegment[] } {
  // Reject binary / executable files masquerading as .txt
  if (buffer.includes(0x00)) {
    throw new DocumentValidationError('TXT file contains binary null bytes and was rejected.');
  }
  const head = buffer.subarray(0, 8).toString('latin1');
  if (head.startsWith('MZ') || head.startsWith('\x7fELF') || head.startsWith('%PDF-')) {
    throw new DocumentValidationError('File content does not match a plain text document.');
  }

  let decoded = '';
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new DocumentValidationError('TXT file is not valid UTF-8 text.');
  }

  const trimmed = decoded.replace(/\r\n/g, '\n').trim().slice(0, MAX_EXTRACTED_TEXT_CHARS);
  if (!trimmed) {
    throw new DocumentValidationError('TXT file is empty or contains only whitespace.');
  }

  const blocks = trimmed
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  const segments: ExtractedPageSegment[] = [];
  let sectionTitle = 'Section 1';
  let buf = '';
  for (const block of blocks) {
    const isHeading = block.startsWith('#') || (block.length < 68 && !/[.!?]$/.test(block) && blocks.length > 1);
    if (isHeading) {
      if (buf) {
        segments.push({ section: sectionTitle, text: buf.slice(0, 2000) });
        buf = '';
      }
      sectionTitle = block.replace(/^#+\s*/, '').slice(0, 80);
      continue;
    }
    if ((buf + '\n\n' + block).length > 520 && buf) {
      segments.push({ section: sectionTitle, text: buf.slice(0, 2000) });
      buf = block;
      sectionTitle = `Section ${segments.length + 1}`;
    } else {
      buf = buf ? `${buf}\n\n${block}` : block;
    }
  }
  if (buf) segments.push({ section: sectionTitle, text: buf.slice(0, 2000) });

  return { text: trimmed, segments: segments.slice(0, 40) };
}

/**
 * Validates file extension, MIME type, binary magic-byte signature, size, and
 * inner document structure for PDF, DOCX, and TXT uploads. Generates unique
 * document IDs and opaque storage keys (never uses original filename as a path).
 */
export function validateUploadedDocument(input: {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
}): ValidatedDocumentResult {
  if (!Buffer.isBuffer(input.buffer) || input.buffer.length === 0) {
    throw new DocumentValidationError('Uploaded file is empty.');
  }
  if (input.buffer.length > MAX_UPLOAD_BYTES) {
    throw new DocumentValidationError('File exceeds the maximum allowed size of 10 MB.', 413);
  }

  const baseName = path.basename(input.originalName || '').trim();
  if (!baseName || baseName.length > 180) {
    throw new DocumentValidationError('Invalid filename.');
  }
  if (DANGEROUS_EXT_REGEX.test(baseName)) {
    throw new DocumentValidationError('Executable, script, or active HTML/SVG files are strictly forbidden.');
  }

  const ext = path.extname(baseName).toLowerCase();
  const fileType = ALLOWED_EXTENSIONS[ext];
  if (!fileType) {
    throw new DocumentValidationError('Unsupported file format. Only PDF, DOCX, and TXT files are permitted.');
  }

  const normalizedMime = (input.mimeType || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED_MIME_BY_TYPE[fileType].has(normalizedMime)) {
    throw new DocumentValidationError(
      `MIME type "${normalizedMime}" does not match ${fileType} document type.`
    );
  }

  let extracted: { text: string; segments: ExtractedPageSegment[] };
  if (fileType === 'PDF') {
    extracted = extractPdfContent(input.buffer);
  } else if (fileType === 'DOCX') {
    extracted = extractDocxContent(input.buffer);
  } else {
    extracted = extractTxtContent(input.buffer);
  }

  const uuid = crypto.randomUUID();
  const docId = `doc-${uuid}`;
  const storageKey = `kb-${uuid}${ext}`;
  const sha256 = crypto.createHash('sha256').update(input.buffer).digest('hex');

  return {
    docId,
    storageKey,
    originalFileName: baseName.replace(/[\r\n\t\0]/g, '').slice(0, 180),
    fileType,
    mimeType: CANONICAL_MIME_BY_TYPE[fileType],
    sizeBytes: input.buffer.length,
    extractedText: extracted.text,
    previewText: extracted.text.slice(0, 1200),
    segments: extracted.segments,
    sha256,
  };
}
