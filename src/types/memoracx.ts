export type AppView = 'frontpage' | 'customer-portal' | 'admin-login' | 'admin';

export type NavSection =
  | 'overview'
  | 'customers'
  | 'conversations'
  | 'knowledge'
  | 'memory'
  | 'analytics'
  | 'settings';

export type UserRole = 'customer' | 'admin';

export type CustomerStatus = 'Active' | 'Pending' | 'Suspended';

export type MemoryCategory =
  | 'Preference'
  | 'Order'
  | 'Issue'
  | 'Interaction';

export type ConversationCategory =
  | 'Billing'
  | 'Technical'
  | 'Product'
  | 'Account'
  | 'Orders'
  | 'Compliance'
  | 'General';

export type KnowledgeDocType = 'PDF' | 'DOCX' | 'TXT' | 'MD';

export type KnowledgeCategory =
  | 'Policies'
  | 'Billing'
  | 'Product'
  | 'Technical'
  | 'FAQ';

export type KnowledgeStatus = 'Indexed' | 'Processing' | 'Needs Review';

export type KnowledgeProcessingStatus = 'Pending' | 'Processing' | 'Ready' | 'Failed';

export interface KnowledgeChunk {
  id: string;
  index: number;
  heading: string;
  text: string;
  tokenCount: number;
  page?: number;
  section?: string;
  embedding?: number[];
}

export interface KnowledgeDoc {
  id: string;
  title: string;
  fileName: string;
  fileType: KnowledgeDocType;
  category: KnowledgeCategory;
  sizeBytes: number;
  status: KnowledgeStatus;
  processingStatus?: KnowledgeProcessingStatus;
  processingError?: string;
  orgId?: string;
  bankId?: string;
  storageKey?: string;
  hindsightDocId?: string;
  operationId?: string;
  uploaderId?: string;
  mimeType?: string;
  ingestMode?: 'hindsight-kb' | 'local-indexed';
  chunkCount: number;
  tokenCount: number;
  previewText: string;
  chunks: KnowledgeChunk[];
  storagePath?: string;
  embeddingProvider?: string;
  uploadedBy: string;
  updatedAt: string;
  recallCount: number;
}

export type ActivityEventType =
  | 'ai_response'
  | 'memory_op'
  | 'kb_retrieval'
  | 'kb_upload'
  | 'handoff'
  | 'api_error'
  | 'csat_rating';

export interface ActivityLogRecord {
  id: string;
  eventType: ActivityEventType;
  summary: string;
  category?: ConversationCategory;
  conversationId?: string;
  customerId?: string;
  docId?: string;
  latencyMs: number;
  tokensUsed: number;
  provider: string;
  status: 'ok' | 'warning' | 'error';
  actorEmail: string;
  timestamp: string;
  createdAtMs?: number;
}

export interface Customer {
  id: string;
  bankId: string;
  name: string;
  email: string;
  company: string;
  status: CustomerStatus;
  plan: 'Starter' | 'Growth' | 'Enterprise';
  joinedAt: string;
  lastSeen: string;
  resolvedCount: number;
  conversationCount: number;
  createdAtMs?: number;
}

export interface Memory {
  id: string;
  customerId: string;
  bankId?: string;
  category: MemoryCategory;
  title: string;
  text: string;
  source: string;
  updatedAt: string;
  pinned: boolean;
  recallCount: number;
  createdAtMs?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  recalledMemoryIds?: string[];
  citedKnowledgeIds?: string[];
}

export interface Conversation {
  id: string;
  customerId: string;
  customerName?: string;
  customerEmail?: string;
  title: string;
  channel: 'Web Chat' | 'Email' | 'API';
  status: 'Open' | 'Resolved' | 'Follow-up';
  category?: ConversationCategory;
  csatRating?: number;
  handoffRequested?: boolean;
  handoffAgent?: string;
  updatedAt: number;
  updatedLabel: string;
  messageCount?: number;
  aiMessageCount?: number;
  messages: ChatMessage[];
}

export interface OverviewDeckItem {
  id: string;
  kind: 'signal' | 'memory' | 'thread';
  category: 'All' | 'Recall' | 'Support' | 'Account';
  title: string;
  summary: string;
  metricLabel: string;
  metricValue: string;
  meta: string;
  linkedSection: NavSection;
  linkedId?: string;
}

export interface AnalyticsPoint {
  label: string;
  customers: number;
  csat: number;
  resolution: number;
  latencyMs: number;
  recalls: number;
  conversations: number;
  aiMessages: number;
  tokensK: number;
  apiCalls: number;
  failedRequests: number;
  handoffs: number;
}

export type TimeframeKey = '7D' | '30D' | '90D';

export interface SystemConfig {
  groqModel: 'llama-3.3-70b-versatile' | 'llama-3.1-8b-instant' | 'mixtral-8x7b-32768';
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
  recallTopK: number;
  recallThreshold: number;
  memoryEnabled: boolean;
  updatedBy?: string;
  updatedLabel?: string;
}

export interface SystemEvent {
  id: string;
  serviceName: 'Groq API' | 'Hindsight' | 'Firebase Auth' | 'Cloud Firestore';
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  resolved: boolean;
  timestamp: string;
  createdAtMs?: number;
}
