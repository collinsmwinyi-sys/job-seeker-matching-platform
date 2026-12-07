'use strict';
/**
 * Tiny in-memory rate limiter (no external dependencies).
 *
 * Fixed-window counter per client IP. State lives in process memory only:
 * it resets on restart and is per-instance, which is acceptable for the
 * current single-instance deployment; swap for a shared store if the
 * server is ever scaled horizontally.
 */
function rateLimit({ windowMs = 15 * 60 * 1000, max = 100, message = 'Too many requests — please try again later.' } = {}) {
  const hits = new Map(); // ip -> { count, resetAt }
  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    let rec = hits.get(ip);
    if (!rec || now >= rec.resetAt) {
      rec = { count: 0, resetAt: now + windowMs };
      hits.set(ip, rec);
    }
    rec.count += 1;
    // Opportunistic cleanup so the map cannot grow without bound.
    if (hits.size > 10000) {
      for (const [k, v] of hits) if (now >= v.resetAt) hits.delete(k);
    }
    if (rec.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((rec.resetAt - now) / 1000)));
      return res.status(429).json({ error: message });
    }
    next();
  };
}

/** Basic security response headers (helmet-style, hand-rolled). */
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'"
  ].join('; '));
  next();
}

module.exports = { rateLimit, securityHeaders };
