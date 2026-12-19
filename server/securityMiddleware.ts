import type { NextFunction, Request, Response } from 'express';
import { rateLimit, type Store } from 'express-rate-limit';

const MAX_ORIGIN_LENGTH = 512;
const MAX_HOST_LENGTH = 255;

/**
 * Linear-time trailing-slash trimmer with strict input-length bounding.
 * Eliminates polynomial backtracking risk from regexes like `/\/+$/`.
 */
export function stripTrailingSlashes(value: string, maxLength = MAX_ORIGIN_LENGTH): string {
  const bounded = value.length > maxLength ? value.slice(0, maxLength) : value;
  let end = bounded.length;
  while (end > 0 && bounded.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return bounded.slice(0, end);
}

/**
 * Parses Express `trust proxy` configuration safely from `process.env.TRUST_PROXY`.
 * Defaults to `1` (single trusted reverse-proxy hop) and refuses blind `true`
 * unless explicitly given a safe numeric hop count or `'loopback'`/`'false'`.
 */
export function resolveTrustProxy(): boolean | number | string {
  const raw = (process.env.TRUST_PROXY || '').trim().toLowerCase();
  if (!raw) return 1;
  if (raw === 'false' || raw === '0') return false;
  if (raw === 'loopback' || raw === 'linklocal' || raw === 'uniquelocal') return raw;
  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    if (Number.isInteger(hops) && hops >= 0 && hops <= 5) return hops;
  }
  return 1;
}

/**
 * Reads a bounded positive integer rate-limit configuration from env.
 */
export function readRateLimitEnv(
  envName: string,
  fallback: number,
  min = 1,
  max = 100_000
): number {
  const raw = (process.env[envName] || '').trim();
  if (!raw || !/^\d+$/.test(raw)) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

let sharedRateLimitStoreFactory: (() => Store) | null = null;

/**
 * Extension point allowing multi-instance deployments to supply a shared
 * `express-rate-limit` Store (e.g., backed by Redis or Memcached) so counters
 * remain consistent across replicas.
 */
export function registerSharedRateLimitStore(factory: () => Store): void {
  sharedRateLimitStoreFactory = factory;
}

export function getOptionalRateLimitStore(): Store | undefined {
  return sharedRateLimitStoreFactory ? sharedRateLimitStoreFactory() : undefined;
}

/**
 * Builds a consistent `express-rate-limit` configuration object with standard
 * draft-7 headers, clear HTTP 429 JSON responses, and Retry-After signaling.
 */
export function buildRateLimitOptions(options: {
  windowMs: number;
  limit: number;
  message: string;
}) {
  const store = getOptionalRateLimitStore();
  return {
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: 'draft-7' as const,
    legacyHeaders: false,
    ...(store ? { store } : {}),
    handler: (req: Request, res: Response): void => {
      const rateInfo = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit;
      const resetMs = rateInfo?.resetTime ? rateInfo.resetTime.getTime() : Date.now() + options.windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetMs - Date.now()) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: options.message,
        retryAfterSeconds,
      });
    },
  };
}

/**
 * Security response headers configured to protect API and SPA responses
 * without breaking embedded preview iframes (intentionally omits X-Frame-Options
 * on HTML pages while locking API responses with default-src 'none').
 */
export function securityHeadersMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

  if (req.path.startsWith('/api/')) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Cache-Control', 'no-store');
  }

  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (!req.path.startsWith('/api/')) {
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "script-src 'self' https://apis.google.com https://www.gstatic.com",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com data:",
          "img-src 'self' data: https://*.googleusercontent.com https://firebasestorage.googleapis.com",
          "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://firebasestorage.googleapis.com wss://*.firebaseio.com",
          "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com",
          "object-src 'none'",
          "base-uri 'self'",
        ].join('; ')
      );
    }
  }

  next();
}

function getAllowedOrigins(): Set<string> {
  const configured = (process.env.ALLOWED_ORIGINS || '')
    .slice(0, 4096)
    .split(',')
    .map((o) => stripTrailingSlashes(o.trim(), MAX_ORIGIN_LENGTH))
    .filter(Boolean);
  return new Set(configured);
}

/**
 * Same-origin & explicit allowlist CORS guard for /api/* routes.
 * Applies strict length bounds and linear-time normalization before parsing,
 * never emits wildcard Access-Control-Allow-Origin: * on authenticated routes,
 * and rejects insecure HTTP origin downgrades in production.
 */
export function apiCorsMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const origin = req.headers.origin;
  if (!origin) {
    next();
    return;
  }

  if (typeof origin !== 'string' || origin.length > MAX_ORIGIN_LENGTH) {
    res.status(403).json({ error: 'Invalid request origin.' });
    return;
  }

  const normalizedOrigin = stripTrailingSlashes(origin.trim(), MAX_ORIGIN_LENGTH);
  if (!normalizedOrigin) {
    res.status(403).json({ error: 'Invalid request origin.' });
    return;
  }

  const rawForwardedHost = req.headers['x-forwarded-host'];
  const forwardedHost =
    typeof rawForwardedHost === 'string' && rawForwardedHost.length <= MAX_HOST_LENGTH
      ? rawForwardedHost.split(',')[0]?.trim()
      : '';
  const rawHost = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
  const host = (forwardedHost || rawHost).slice(0, MAX_HOST_LENGTH);
  const allowedConfigured = getAllowedOrigins();

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(normalizedOrigin);
  } catch {
    res.status(403).json({ error: 'Invalid request origin.' });
    return;
  }

  if (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') {
    res.status(403).json({ error: 'Invalid request origin.' });
    return;
  }

  if (
    process.env.NODE_ENV === 'production' &&
    parsedOrigin.protocol !== 'https:'
  ) {
    res.status(403).json({ error: 'Insecure cross-origin request denied.' });
    return;
  }

  const isSameHost = Boolean(host && parsedOrigin.host === host);
  const isExplicitlyAllowed = allowedConfigured.has(normalizedOrigin);

  if (!isSameHost && !isExplicitlyAllowed) {
    res.status(403).json({ error: 'Cross-origin request denied.' });
    return;
  }

  res.setHeader('Access-Control-Allow-Origin', normalizedOrigin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '600');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
}

interface RateBucket {
  count: number;
  resetAt: number;
}

const userBuckets = new Map<string, RateBucket>();

function checkUserBucket(
  key: string,
  windowMs: number,
  maxRequests: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (userBuckets.size > 5000) {
    for (const [k, b] of userBuckets.entries()) {
      if (b.resetAt <= now) userBuckets.delete(k);
    }
  }

  const existing = userBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    userBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }

  existing.count += 1;
  if (existing.count > maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

/**
 * Per-authenticated-user rate limit check (secondary layer behind IP-based
 * `express-rate-limit` middleware) so abusive tokens cannot drain inference
 * or upload quota by rotating IP addresses.
 */
export function enforceUserRateLimit(
  res: Response,
  label: string,
  uid: string,
  windowMs: number,
  maxRequests: number
): boolean {
  const result = checkUserBucket(`${label}:uid:${uid}`, windowMs, maxRequests);
  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfterSec));
    res.status(429).json({
      error: 'Rate limit reached for your account. Please wait briefly before retrying.',
      retryAfterSeconds: result.retryAfterSec,
    });
    return false;
  }
  return true;
}

/**
 * Creates a standard `express-rate-limit` middleware instance using shared
 * defaults (headers, 429 JSON format, safe IP key generator).
 */
export function createStandardRateLimiter(options: {
  windowMs: number;
  limit: number;
  message: string;
}) {
  return rateLimit(buildRateLimitOptions(options));
}

/**
 * Clears per-user rate limit buckets (used exclusively by automated tests).
 */
export function clearRateLimitBucketsForTests(): void {
  userBuckets.clear();
}

const SECRET_MARKERS = ['gsk_', 'sk-', 'aiza', 'ghp_', 'bearer ', 'http://', 'https://'];

/**
 * Redacts internal URLs, keys, tokens, or upstream body dumps from error strings
 * using bounded linear-time string checks (zero regex backtracking).
 */
export function sanitizeErrorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : '';
  if (!raw) return fallback;
  const lower = raw.toLowerCase();
  if (
    SECRET_MARKERS.some((marker) => lower.includes(marker)) ||
    (lower.includes('begin ') && lower.includes('private key'))
  ) {
    return fallback;
  }
  return raw.slice(0, 140);
}
