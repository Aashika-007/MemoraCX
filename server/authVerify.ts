import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkFirestoreAdminDoc } from './firestoreRest.js';

interface FirebaseProjectConfig {
  projectId: string;
}

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAdmin: boolean;
  idToken: string;
}

const DEFAULT_BOOTSTRAPPED_ADMIN_EMAIL = 'b.aashikareddy123@gmail.com';
const CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedProjectId: string | null = null;
let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

// Short-lived cache for delegated /admins/{uid} lookups to limit Firestore reads
const adminDocCache = new Map<string, { isAdmin: boolean; expiresAt: number }>();

function getBootstrappedAdminEmail(): string {
  return (process.env.BOOTSTRAPPED_ADMIN_EMAIL || DEFAULT_BOOTSTRAPPED_ADMIN_EMAIL)
    .trim()
    .toLowerCase();
}

function getProjectId(): string {
  if (cachedProjectId) return cachedProjectId;
  if (process.env.FIREBASE_PROJECT_ID) {
    cachedProjectId = process.env.FIREBASE_PROJECT_ID.trim();
    return cachedProjectId;
  }
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as FirebaseProjectConfig;
  if (!parsed.projectId || typeof parsed.projectId !== 'string') {
    throw new Error('Firebase projectId is not configured.');
  }
  cachedProjectId = parsed.projectId.trim();
  return cachedProjectId;
}

async function getGoogleCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && now < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  const res = await fetch(CERTS_URL, { signal: controller.signal }).finally(() =>
    clearTimeout(timer)
  );
  if (!res.ok) {
    throw new Error('Unable to fetch Firebase public signing certificates.');
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.min(3600, Number(maxAgeMatch[1])) : 300;
  cachedCerts = (await res.json()) as Record<string, string>;
  certsExpiresAt = now + Math.max(60, maxAgeSec) * 1000;
  return cachedCerts;
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4;
  const padded = padding === 0 ? normalized : normalized + '='.repeat(4 - padding);
  return Buffer.from(padded, 'base64');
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
): Promise<boolean> {
  if (!emailVerified) return false;
  if (email === getBootstrappedAdminEmail()) return true;

  const now = Date.now();
  const cached = adminDocCache.get(uid);
  if (cached && cached.expiresAt > now) {
    return cached.isAdmin;
  }

  const isDelegatedAdmin = await checkFirestoreAdminDoc(uid, idToken);
  if (adminDocCache.size > 1000) {
    for (const [k, v] of adminDocCache.entries()) {
      if (v.expiresAt <= now) adminDocCache.delete(k);
    }
  }
  adminDocCache.set(uid, { isAdmin: isDelegatedAdmin, expiresAt: now + 30_000 });
  return isDelegatedAdmin;
}

/**
 * Cryptographically verifies a Firebase Auth RS256 ID token against Google's
 * public x509 certificates without requiring a private service account key,
 * and checks both bootstrapped and Firestore-delegated admin privileges.
 */
export async function verifyFirebaseBearerToken(
  authHeader: string | undefined
): Promise<VerifiedFirebaseToken> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new Error('Missing Authorization Bearer token.');
  }
  const token = authHeader.slice(7).trim();
  if (token.length === 0 || token.length > 4096) {
    throw new Error('Invalid Firebase ID token length.');
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email?: string;
    email_verified?: boolean;
  };
  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
  } catch {
    throw new Error('Malformed Firebase ID token encoding.');
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new Error('Unsupported token signature algorithm.');
  }

  let certs = await getGoogleCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    certs = await getGoogleCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error('Unknown Firebase signing key.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const valid = verifier.verify(certPem, base64UrlDecode(sigB64));
  if (!valid) {
    throw new Error('Invalid Firebase ID token signature.');
  }

  const projectId = getProjectId();
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) {
    throw new Error('Token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Token issuer mismatch.');
  }
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) {
    throw new Error('Token missing valid subject.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase ID token has expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Invalid token issued-at timestamp.');
  }
  if (
    typeof payload.auth_time === 'number' &&
    payload.auth_time > nowSec + 300
  ) {
    throw new Error('Invalid token auth_time claim.');
  }

  const uid = sanitizeIdentifier(payload.sub);
  const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : '';
  const emailVerified = payload.email_verified === true;
  const isAdmin = await resolveAdminStatus(uid, email, emailVerified, token);

  return {
    uid,
    email,
    emailVerified,
    isAdmin,
    idToken: token,
  };
}
