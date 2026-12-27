// Small in-memory fixed-window limiter (per IP). Enough to slow password guessing on a single instance.
export function rateLimit({ windowMs = 60_000, max = 30, now = Date.now } = {}) {
  const hits = new Map();
  return (req, res, next) => {
    const t = now();
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    let h = hits.get(key);
    if (!h || t - h.start >= windowMs) { h = { start: t, n: 0 }; hits.set(key, h); }
    h.n += 1;
    if (hits.size > 5000) for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
    if (h.n > max) {
      res.set('Retry-After', String(Math.ceil((h.start + windowMs - t) / 1000)));
      return res.status(429).json({ error: 'too_many_requests', message: 'Too many attempts. Try again in a minute.' });
    }
    next();
  };
}
