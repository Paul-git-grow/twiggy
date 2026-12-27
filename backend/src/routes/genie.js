import { Router } from 'express';
import { requireAuth } from '../lib/auth.js';
import { runAgent } from '../genie/agent.js';
import { groqLLM } from '../genie/groq.js';

export function genieRouter({ llmFactory } = {}) {
  const customLlm = !!llmFactory;
  llmFactory ||= () => groqLLM();
  const router = Router();
  router.use(requireAuth);

  // POST /api/genie/chat  { messages: [...] }  ->  text/event-stream of JSON events
  router.post('/chat', async (req, res) => {
    const messages = req.body?.messages;
    if (!Array.isArray(messages) || !messages.length || messages.at(-1)?.role !== 'user' || typeof messages.at(-1)?.content !== 'string' || !messages.at(-1).content.trim()) {
      return res.status(400).json({ error: 'invalid_request', message: 'Send { messages: [...] } ending with a user message.' });
    }
    if (!(process.env.LLM_API_KEY || process.env.GROQ_API_KEY) && !customLlm) {
      return res.status(503).json({ error: 'llm_not_configured', message: 'GROQ_API_KEY (or LLM_API_KEY) is not set on the server.' });
    }
    res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const ac = new AbortController();
    res.on('close', () => ac.abort());
    const emit = (evt) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(evt)}\n\n`); };
    // Keep-alive: while we wait on LLM rate limits or retries nothing is written, and clients/proxies
    // drop idle connections (undici: 5 min). An SSE comment line is ignored by clients but resets timers.
    const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 10000);
    try {
      await runAgent({ user: req.user, messages, llm: llmFactory(), emit, signal: ac.signal });
    } catch (e) {
      if (ac.signal.aborted) { clearInterval(heartbeat); return; } // client went away, nothing to report
      console.error('Genie error', e);
      const m = String(e.message);
      const model = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
      let message;
      if (/ 401|invalid_api_key/i.test(m)) message = 'Groq rejected the API key (401). Check GROQ_API_KEY in backend/.env, then restart the backend.';
      else if (/ 429/.test(m)) message = 'The AI service is rate limited right now. Please try again in a few seconds.';
      else if (/model_decommissioned|model_not_found|does not exist|decommissioned/i.test(m)) message = `Groq model "${model}" is not available any more. Set GROQ_MODEL in backend/.env (run: node scripts/check-groq.mjs to see the list).`;
      else message = `The AI service returned an error: ${m.slice(0, 220)}`;
      emit({ type: 'error', message });
      emit({ type: 'done', stats: {} });
    }
    clearInterval(heartbeat);
    res.end();
  });

  return router;
}
