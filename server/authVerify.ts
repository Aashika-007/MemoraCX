import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { checkFirestoreAdminDoc } from './firestoreRest.js';

interface FirebaseProjectConfig {
  projectId: string;
}

export type AdminResolutionSource = 'allowlist' | 'firestore' | 'none';

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  isAdmin: boolean;
  role: 'admin' | 'customer';
  adminSource: AdminResolutionSource;
  idToken: string;
}

export type TokenVerifierFn = (idToken: string) => Promise<DecodedIdToken>;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Server-side bootstrap fallback used ONLY when neither ADMIN_EMAILS nor
// BOOTSTRAPPED_ADMIN_EMAIL is defined in the runtime environment.
const DEFAULT_BOOTSTRAPPED_ADMIN_EMAIL = 'b.aashikareddy123@gmail.com';

let cachedProjectId: string | null = null;
let cachedAdminApp: App | null = null;

// Short-lived cache for delegated /admins/{uid} lookups to limit Firestore reads.
// ADMIN_EMAILS allowlist checks are NEVER cached so env updates apply immediately.
const adminDocCache = new Map<string, { isAdmin: boolean; expiresAt: number }>();

export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim()
    .toLowerCase();
}

function isBasicEmail(email: string): boolean {
  return (
    email.length >= 3 &&
    email.length <= 254 &&
    !email.includes(' ') &&
    email.includes('@') &&
    email.indexOf('@') === email.lastIndexOf('@') &&
    email.slice(email.indexOf('@') + 1).includes('.')
  );
}

/**
 * Parses the server-side administrator email allowlist from `ADMIN_EMAILS`
 * (comma/semicolon/whitespace separated) and optional legacy
 * `BOOTSTRAPPED_ADMIN_EMAIL`.
 *
 * When either env var is explicitly set (including an empty string), ONLY the
 * configured environment values are used and the default fallback is disabled.
 */
export function getAdminEmailAllowlist(): {
  emails: Set<string>;
  source: 'env' | 'default';
} {
  const hasAdminEmailsEnv = process.env.ADMIN_EMAILS !== undefined;
  const hasLegacyEnv = process.env.BOOTSTRAPPED_ADMIN_EMAIL !== undefined;

  if (hasAdminEmailsEnv || hasLegacyEnv) {
    const combined = [
      process.env.ADMIN_EMAILS || '',
      process.env.BOOTSTRAPPED_ADMIN_EMAIL || '',
    ].join(',');
    const emails = new Set<string>();
    for (const part of combined.split(/[,;\s]+/)) {
      const normalized = normalizeEmail(part);
      if (isBasicEmail(normalized)) {
        emails.add(normalized);
      }
    }
    return { emails, source: 'env' };
  }

  return {
    emails: new Set([normalizeEmail(DEFAULT_BOOTSTRAPPED_ADMIN_EMAIL)]),
    source: 'default',
  };
}

function readProjectIdFromConfigFile(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(__dirname, 'firebase-applet-config.json'),
    path.resolve(__dirname, '../firebase-applet-config.json'),
  ];
  for (const configPath of candidates) {
    try {
      if (!fs.existsSync(configPath)) continue;
      const raw = fs.readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(raw) as FirebaseProjectConfig;
      if (typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
        return parsed.projectId.trim();
      }
    } catch {
      // Try next candidate path
    }
  }
  return null;
}

export function getFirebaseProjectId(): string {
  if (cachedProjectId) return cachedProjectId;

  const envProjectId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    process.env.GCLOUD_PROJECT ||
    ''
  ).trim();

  const resolved = envProjectId || readProjectIdFromConfigFile();
  if (!resolved) {
    throw new Error('Firebase projectId is not configured.');
  }
  cachedProjectId = resolved;
  return cachedProjectId;
}

/**
 * Initializes Firebase Admin SDK once per process / serverless cold start.
 *
 * Uses only `{ projectId }` so ID token verification (`verifyIdToken`) works
 * identically in local dev, AI Studio preview, and Vercel production without
 * requiring a private service-account key or IAM privileges.
 */
export function getFirebaseAdminApp(): App {
  if (cachedAdminApp) return cachedAdminApp;
  const projectId = getFirebaseProjectId();
  cachedAdminApp = getApps().length > 0 ? getApp() : initializeApp({ projectId });
  return cachedAdminApp;
}

export function sanitizeIdentifier(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
}

export function isValidIdentifier(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length >= 1 &&
    raw.length <= 128 &&
    /^[a-zA-Z0-9_-]+$/.test(raw)
  );
}

export function buildIsolatedBankId(customerId: string): string {
  const safe = sanitizeIdentifier(customerId).toLowerCase() || 'unknown';
  return `memoracx-customer-${safe}`.slice(0, 160);
}

async function resolveAdminStatus(
  uid: string,
  email: string,
  emailVerified: boolean,
  idToken: string
): Promise<{ isAdmin: boolean; source: AdminResolutionSource }> {
  // Unverified email addresses can never receive administrator privileges.
  if (!emailVerified) {
    return { isAdmin: false, source: 'none' };
  }

  // Always evaluate ADMIN_EMAILS dynamically so config updates take effect immediately.
  const allowlist = getAdminEmailAllowlist();
  if (email && allowlist.emails.has(email)) {
    return { isAdmin: true, source: 'allowlist' };
  }

  const now = Date.now();
  const cached = adminDocCache.get(uid);
  if (cached && cached.expiresAt > now) {
    return cached.isAdmin
      ? { isAdmin: true, source: 'firestore' }
      : { isAdmin: false, source: 'none' };
  }

  const isDelegatedAdmin = await checkFirestoreAdminDoc(uid, idToken);
  if (adminDocCache.size > 1000) {
    for (const [k, v] of adminDocCache.entries()) {
      if (v.expiresAt <= now) adminDocCache.delete(k);
    }
  }
  // Cache positive hits slightly longer than negatives so newly granted admins propagate fast.
  adminDocCache.set(uid, {
    isAdmin: isDelegatedAdmin,
    expiresAt: now + (isDelegatedAdmin ? 30_000 : 5_000),
  });
  return isDelegatedAdmin
    ? { isAdmin: true, source: 'firestore' }
    : { isAdmin: false, source: 'none' };
}

async function defaultVerifyIdToken(idToken: string): Promise<DecodedIdToken> {
  const adminAuth = getAuth(getFirebaseAdminApp());
  return adminAuth.verifyIdToken(idToken);
}

// Injectable test hook so automated unit tests can verify RBAC & header handling
// without minting live Google private keys.
let activeTokenVerifier: TokenVerifierFn = defaultVerifyIdToken;

export function setTokenVerifierForTests(verifier: TokenVerifierFn | null): void {
  activeTokenVerifier = verifier ?? defaultVerifyIdToken;
}

export function clearAdminCacheForTests(): void {
  adminDocCache.clear();
  cachedProjectId = null;
  cachedAdminApp = null;
}

/**
 * Verifies a Firebase Auth ID token using the Firebase Admin SDK and resolves
 * administrator status strictly from verified token claims + server-side
 * `ADMIN_EMAILS` allowlist or authorized Firestore `/admins/{uid}` document.
 */
export async function verifyFirebaseBearerToken(
  authHeader: string | undefined
): Promise<VerifiedFirebaseToken> {
  if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    throw new Error('Missing Authorization Bearer token.');
  }
  const token = authHeader.slice(7).trim();
  if (token.length === 0 || token.length > 4096) {
    throw new Error('Invalid Firebase ID token length.');
  }
  if (token.split('.').length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  let decoded: DecodedIdToken;
  try {
    decoded = await activeTokenVerifier(token);
  } catch {
    throw new Error('Invalid or expired Firebase ID token.');
  }

  if (!decoded || typeof decoded.uid !== 'string' || !decoded.uid.trim() || decoded.uid.length > 128) {
    throw new Error('Token missing valid subject.');
  }

  const uid = sanitizeIdentifier(decoded.uid);
  const email = normalizeEmail(decoded.email);
  const emailVerified = decoded.email_verified === true;
  const displayName =
    typeof decoded.name === 'string' && decoded.name.trim()
      ? decoded.name.trim().slice(0, 100)
      : email
        ? email.split('@')[0].slice(0, 100)
        : 'Account';

  const adminStatus = await resolveAdminStatus(uid, email, emailVerified, token);

  return {
    uid,
    email,
    emailVerified,
    displayName,
    isAdmin: adminStatus.isAdmin,
    role: adminStatus.isAdmin ? 'admin' : 'customer',
    adminSource: adminStatus.source,
    idToken: token,
  };
}
