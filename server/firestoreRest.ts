import fs from 'node:fs';
import path from 'node:path';
import type { MemoryRecordInput } from './hindsightClient.js';

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

export interface TrustedUserRecord {
  uid: string;
  displayName: string;
  company: string;
  orgId: string;
  role: 'customer' | 'admin';
  status: string;
  bankId: string;
}

interface FirestoreFieldValue {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  timestampValue?: string;
}

interface FirestoreDocument {
  name?: string;
  fields?: Record<string, FirestoreFieldValue>;
}

let cachedConfig: { projectId: string; databaseId: string } | null = null;

function getFirestoreTarget(): { projectId: string; databaseId: string } {
  if (cachedConfig) return cachedConfig;

  let projectId = (process.env.FIREBASE_PROJECT_ID || '').trim();
  let databaseId = (process.env.FIRESTORE_DATABASE_ID || '').trim();

  if (!projectId || !databaseId) {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as FirebaseAppletConfig;
    if (!projectId) projectId = (parsed.projectId || '').trim();
    if (!databaseId) databaseId = (parsed.firestoreDatabaseId || '(default)').trim();
  }

  if (!projectId) {
    throw new Error('Firebase project configuration is missing.');
  }

  cachedConfig = { projectId, databaseId: databaseId || '(default)' };
  return cachedConfig;
}

function getBaseUrl(): string {
  const { projectId, databaseId } = getFirestoreTarget();
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}/documents`;
}

export function normalizeOrgId(raw?: string | null): string {
  const defaultOrg = (process.env.DEFAULT_ORG_ID || 'memoracx-default')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .slice(0, 64);

  if (!raw || !raw.trim()) return defaultOrg || 'memoracx-default';
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return cleaned || defaultOrg || 'memoracx-default';
}

export function getDefaultOrgId(): string {
  return normalizeOrgId(process.env.DEFAULT_ORG_ID || 'memoracx-default');
}

function strField(fields: Record<string, FirestoreFieldValue> | undefined, key: string): string {
  const v = fields?.[key]?.stringValue;
  return typeof v === 'string' ? v : '';
}

function boolField(fields: Record<string, FirestoreFieldValue> | undefined, key: string): boolean {
  return fields?.[key]?.booleanValue === true;
}

function intField(fields: Record<string, FirestoreFieldValue> | undefined, key: string): number {
  const raw = fields?.[key]?.integerValue;
  if (typeof raw === 'string') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  const d = fields?.[key]?.doubleValue;
  return typeof d === 'number' && Number.isFinite(d) ? d : 0;
}

function extractDocId(fullName: string | undefined): string {
  if (!fullName) return '';
  const idx = fullName.lastIndexOf('/');
  return idx >= 0 ? fullName.slice(idx + 1) : fullName;
}

/**
 * Checks whether a verified Firebase user has a document in `/admins/{uid}`
 * using the caller's own verified ID token (no service account required).
 */
export async function checkFirestoreAdminDoc(
  uid: string,
  idToken: string
): Promise<boolean> {
  const safeUid = uid.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeUid || !idToken) return false;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${getBaseUrl()}/admins/${encodeURIComponent(safeUid)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Fetches a user's authoritative profile document from Cloud Firestore using
 * the caller's verified Firebase ID token so identity, org, and display name
 * come from authorized database records rather than request-body fields.
 */
export async function fetchTrustedUserProfile(
  uid: string,
  idToken: string
): Promise<TrustedUserRecord | null> {
  const safeUid = uid.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeUid || !idToken) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${getBaseUrl()}/users/${encodeURIComponent(safeUid)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (!res.ok) return null;
    const doc = (await res.json()) as FirestoreDocument;
    const fields = doc.fields;
    if (!fields) return null;

    const company = strField(fields, 'company').slice(0, 100);
    const explicitOrg = strField(fields, 'orgId').slice(0, 64);
    const roleRaw = strField(fields, 'role');
    return {
      uid: safeUid,
      displayName: strField(fields, 'displayName').slice(0, 100) || 'Customer',
      company,
      // Single-tenant MemoraCX workspace maps users without explicit orgId to the workspace org
      orgId: explicitOrg ? normalizeOrgId(explicitOrg) : getDefaultOrgId(),
      role: roleRaw === 'admin' ? 'admin' : 'customer',
      status: strField(fields, 'status') || 'Active',
      bankId: strField(fields, 'bankId') || `memoracx-customer-${safeUid.toLowerCase()}`,
    };
  } catch {
    return null;
  }
}

/**
 * Queries a customer's isolated `/memories` documents directly from Cloud Firestore
 * using the caller's verified Firebase ID token. Firestore security rules enforce
 * that non-admins can only read records where `customerId == request.auth.uid`.
 */
export async function fetchTrustedCustomerMemories(
  customerId: string,
  bankId: string,
  idToken: string
): Promise<{ memories: MemoryRecordInput[]; loaded: boolean }> {
  const safeCustomerId = customerId.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeCustomerId || !idToken) {
    return { memories: [], loaded: false };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(`${getBaseUrl()}:runQuery`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'memories' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'customerId' },
              op: 'EQUAL',
              value: { stringValue: safeCustomerId },
            },
          },
          limit: 100,
        },
      }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (!res.ok) {
      return { memories: [], loaded: false };
    }

    const rows = (await res.json()) as Array<{ document?: FirestoreDocument }>;
    const validCategories = new Set(['Preference', 'Order', 'Issue', 'Interaction']);
    const memories: MemoryRecordInput[] = [];

    for (const row of rows) {
      const doc = row.document;
      if (!doc?.fields) continue;
      const docCustomerId = strField(doc.fields, 'customerId');
      // Defense-in-depth: double-check customerId match on the server even after Firestore rules
      if (docCustomerId !== safeCustomerId) continue;

      const rawCat = strField(doc.fields, 'category');
      memories.push({
        id: extractDocId(doc.name) || `mem-${memories.length + 1}`,
        customerId: safeCustomerId,
        bankId,
        category: validCategories.has(rawCat)
          ? (rawCat as MemoryRecordInput['category'])
          : 'Interaction',
        title: strField(doc.fields, 'title').slice(0, 120) || 'Memory',
        text: strField(doc.fields, 'text').slice(0, 2000),
        source: strField(doc.fields, 'source').slice(0, 120) || 'Firestore',
        pinned: boolField(doc.fields, 'pinned'),
        recallCount: Math.max(0, intField(doc.fields, 'recallCount')),
        updatedAt: doc.fields.updatedAt?.timestampValue || '',
      });
    }

    return { memories, loaded: true };
  } catch {
    return { memories: [], loaded: false };
  }
}
