import type { RequestHandler } from 'express';
import { HttpError } from '../lib/errors.js';

const WINDOW_MS = 60_000;
const MAX_REQUESTS = 8;
const MAX_CLIENTS = 10_000;

// A bounded, process-local counter. Never evict an active client just to make room.
export function authRateLimit(now = () => performance.now(), maxClients = MAX_CLIENTS): RequestHandler {
  const counts = new Map<string, number>();
  let window = -1;

  return (req, res, next) => {
    const time = now();
    const current = Math.floor(time / WINDOW_MS);
    if (current !== window) {
      counts.clear();
      window = current;
    }

    // Express does not trust forwarded IP headers by default.
    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const count = counts.get(ip);
    if ((count === undefined && counts.size >= maxClients) || (count ?? 0) >= MAX_REQUESTS) {
      res.setHeader('Retry-After', Math.ceil(((current + 1) * WINDOW_MS - time) / 1000));
      return next(new HttpError(429, 'RATE_LIMITED', 'Too many authentication requests'));
    }

    counts.set(ip, (count ?? 0) + 1);
    next();
  };
}
