import express from 'express';
import cors from 'cors';
import authRoutes from './routes/auth.js';
import evalRoutes from './routes/eval.js';
import commerceRoutes from './routes/commerce.js';
import { mcpHandler, methodNotAllowed } from './mcp/server.js';
import { genieRouter } from './routes/genie.js';
import { orderStreamRouter } from './routes/orderStream.js';
import { rateLimit } from './lib/rateLimit.js';

export function createApp({ mcpOptions, genieOptions, streamOptions } = {}) {
  const app = express();
  app.set('trust proxy', 1); // behind Render's proxy, req.ip must be the client
  app.disable('x-powered-by');
  app.use((_req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' }); next(); });
  app.use(cors());
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.use(['/api/auth/login', '/api/auth/signup'], rateLimit({ windowMs: 60_000, max: Number(process.env.AUTH_RATE_LIMIT || 30) })); // password-guessing brake
  app.use('/api/auth', authRoutes);
  app.use('/api', authRoutes); // exposes GET/PUT /api/me
  app.use('/api/eval', evalRoutes);
  app.post('/mcp', mcpHandler(mcpOptions));
  app.get('/mcp', methodNotAllowed);
  app.delete('/mcp', methodNotAllowed);
  app.use('/api/genie', genieRouter(genieOptions));
  app.use('/api/orders/stream', orderStreamRouter(streamOptions)); // before commerceRoutes so /orders/:id does not swallow it
  app.use('/api', commerceRoutes);

  app.use((_req, res) => res.status(404).json({ error: 'not_found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
    console.error(err);
    res.status(500).json({ error: 'internal_error' });
  });
  return app;
}
