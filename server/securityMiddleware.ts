import type { NextFunction, Request, Response } from 'express';

/**
 * Security response headers configured to protect API and SPA responses
 * without breaking embedded preview iframes (intentionally omits X-Frame-Options).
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

  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    // Strict CSP for production SPA assets and allowed Google/Firebase services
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
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return new Set(configured);
}

/**
 * Same-origin & explicit allowlist CORS guard for /api/* routes.
 * Never emits wildcard Access-Control-Allow-Origin: * on authenticated routes.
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

  const normalizedOrigin = origin.replace(/\/+$/, '');
  const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim();
  const host = (forwardedHost || req.headers.host || '').trim();
  const allowedConfigured = getAllowedOrigins();

  let originHost = '';
  try {
    originHost = new URL(normalizedOrigin).host;
  } catch {
    res.status(403).json({ error: 'Invalid request origin.' });
    return;
  }

  const isSameHost = Boolean(host && originHost === host);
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

const buckets = new Map<string, RateBucket>();

/**
 * In-memory sliding-window rate limiter keyed by client IP + bucket label.
 */
export function createRateLimiter(options: {
  label: string;
  windowMs: number;
  maxRequests: number;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    // Periodic opportunistic pruning to keep memory bounded
    if (buckets.size > 5000) {
      for (const [key, b] of buckets.entries()) {
        if (b.resetAt <= now) buckets.delete(key);
      }
    }

    const forwardedFor = (req.headers['x-forwarded-for'] as string | undefined)
      ?.split(',')[0]
      ?.trim();
    const clientIp = forwardedFor || req.socket.remoteAddress || 'unknown';
    const key = `${options.label}:${clientIp}`;

    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    existing.count += 1;
    if (existing.count > options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'Too many requests. Please wait briefly before retrying.',
      });
      return;
    }

    next();
  };
}

/**
 * Redacts internal URLs, keys, or upstream body dumps from error strings.
 */
export function sanitizeErrorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : '';
  if (!raw) return fallback;
  if (/gsk_|sk-|AIza|Bearer\s+[a-zA-Z0-9._-]+|https?:\/\//i.test(raw)) {
    return fallback;
  }
  return raw.slice(0, 140);
}
