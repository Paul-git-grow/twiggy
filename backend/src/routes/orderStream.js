import { Router } from 'express';
import { requireAuth } from '../lib/auth.js';
import * as commerce from '../lib/commerce.js';
import { createOrderWatcher } from '../lib/orderStream.js';

/** GET /api/orders/stream  (Authorization: Bearer <jwt>)  -> text/event-stream of {type:'order'} events. */
export function orderStreamRouter({ service = commerce, intervalMs = 2000 } = {}) {
  const router = Router();
  router.get('/', requireAuth, (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const emit = (evt) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(evt)}\n\n`); };
    const watcher = createOrderWatcher({ user: req.user, service, emit, intervalMs });
    const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 15000);
    res.on('close', () => { clearInterval(heartbeat); watcher.stop(); });
    watcher.start();
  });
  return router;
}
