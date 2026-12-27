// Minimal streaming client for Groq's OpenAI-compatible chat API (no SDK dependency).
// Yields: {type:'text', delta} | {type:'tool_calls', calls:[{id,name,arguments}]} | {type:'usage', prompt, completion}
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Sliding 60s window limiter for tokens-per-minute and requests-per-minute, so a free-tier
 * quota is waited out instead of failing with 429. tpm/rpm of 0 disables that dimension.
 */
export function createLimiter({ tpm = 0, rpm = 0, now = Date.now, sleep: nap = sleep } = {}) {
  const log = [];
  return async function acquire(tokens) {
    if (!tpm && !rpm) return;
    for (;;) {
      const t = now();
      while (log.length && t - log[0].t >= 60000) log.shift();
      const used = log.reduce((n, x) => n + x.tokens, 0);
      // a single request bigger than the whole budget is let through once the window is empty
      const overTokens = tpm && log.length && used + tokens > tpm;
      const overReqs = rpm && log.length >= rpm;
      if (!overTokens && !overReqs) break;
      await nap(Math.max(250, 60000 - (t - log[0].t) + 50));
    }
    log.push({ t: now(), tokens });
  };
}
const estimateTokens = (messages, tools, maxOut) => Math.ceil(JSON.stringify({ messages, tools }).length / 3.5) + maxOut;
let sharedGroqLimiter;

// Tried in order. The first model that Groq accepts is remembered for the rest of the process.
export const DEFAULT_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile'];
let workingModel;

// Provider is configurable. Anything OpenAI-compatible with tool calling and streaming works:
//   Groq (default):  LLM_API_KEY / GROQ_API_KEY, optional LLM_MODEL / GROQ_MODEL
//   Gemini:          LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/chat/completions  LLM_MODEL=gemini-2.5-flash
//   OpenRouter:      LLM_BASE_URL=https://openrouter.ai/api/v1/chat/completions  LLM_MODEL=<model id>
export function groqLLM({
  apiKey = process.env.LLM_API_KEY || process.env.GROQ_API_KEY,
  model = process.env.LLM_MODEL || process.env.GROQ_MODEL,
  baseUrl = process.env.LLM_BASE_URL || GROQ_URL,
  fetchImpl = fetch,
  maxRetries = 5,
  limiter,
} = {}) {
  const isGroq = baseUrl.includes('groq.com');
  const maxOut = 900;
  limiter ||= isGroq
    ? (sharedGroqLimiter ||= createLimiter({ tpm: Number(process.env.LLM_TPM ?? 7000), rpm: Number(process.env.LLM_RPM ?? 9) }))
    : createLimiter({ tpm: Number(process.env.LLM_TPM ?? 0), rpm: Number(process.env.LLM_RPM ?? (baseUrl.includes('generativelanguage') ? 12 : 0)) }); // Gemini free tier is ~15 RPM: wait instead of failing with 429
  const candidates = isGroq ? [...new Set([model, ...DEFAULT_MODELS].filter(Boolean))] : [model].filter(Boolean);
  return {
    get model() { return workingModel || candidates[0]; },
    async *stream({ messages, tools, signal }) {
      let res;
      const order = workingModel ? [workingModel, ...candidates.filter((m) => m !== workingModel)] : candidates;
      let lastErr;
      for (const m of order) {
        const hasTools = Array.isArray(tools) && tools.length > 0; // some providers reject an empty tools array
        const body = { model: m, messages, ...(hasTools ? { tools, tool_choice: 'auto' } : {}), temperature: 0.2, max_tokens: maxOut, stream: true };
        // gpt-oss models are reasoning models: keep them fast and cheap, and do not stream reasoning back.
        if (isGroq && m.startsWith('openai/gpt-oss')) { body.reasoning_effort = 'low'; body.include_reasoning = false; }
        res = undefined;
        for (let attempt = 0; ; attempt++) {
          await limiter(estimateTokens(messages, tools, maxOut));
          const r = await fetchImpl(baseUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
            body: JSON.stringify(body),
            signal,
          });
          if (r.ok) { res = r; break; }
          const text = await r.text().catch(() => '');
          if (r.status === 404 && /model_not_found|does not exist|decommissioned/i.test(text)) { lastErr = new Error(`${isGroq ? 'Groq' : 'LLM'} API ${r.status}: ${text.slice(0, 300)}`); break; } // try next model
          const retryable = r.status === 429 || r.status >= 500 || (r.status === 400 && /tool_use_failed/.test(text));
          if (!retryable || attempt >= maxRetries) throw new Error(`${isGroq ? 'Groq' : 'LLM'} API ${r.status}: ${text.slice(0, 300)}`);
          const hinted = Number(r.headers.get('retry-after'));
          await sleep(Math.min(30000, (Number.isFinite(hinted) && hinted > 0 ? hinted : 2 ** (attempt + 1)) * 1000));
        }
        if (res) { workingModel = m; break; }
      }
      if (!res) throw lastErr || new Error('LLM: no model configured. Set LLM_MODEL (or use Groq).');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const calls = [];
      let buf = '';
      let usage;
      const handle = function* (payload) {
        if (payload === '[DONE]') return;
        let j;
        try { j = JSON.parse(payload); } catch { return; }
        const u = j.usage || j.x_groq?.usage;
        if (u) usage = { prompt: u.prompt_tokens ?? 0, completion: u.completion_tokens ?? 0 };
        const delta = j.choices?.[0]?.delta;
        if (!delta) return;
        if (delta.content) yield { type: 'text', delta: delta.content };
        for (const tc of delta.tool_calls || []) {
          const c = (calls[tc.index ?? 0] ||= { id: '', name: '', arguments: '' });
          if (tc.id) c.id = tc.id;
          if (tc.function?.name) c.name += tc.function.name;
          if (tc.function?.arguments) c.arguments += tc.function.arguments;
          // Gemini 3 returns a thought_signature here and requires it back on the next request.
          if (tc.extra_content && typeof tc.extra_content === 'object') c.extra_content = { ...(c.extra_content || {}), ...tc.extra_content };
        }
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of block.split('\n')) if (line.startsWith('data:')) yield* handle(line.slice(5).trim());
        }
      }
      if (buf.trim().startsWith('data:')) yield* handle(buf.trim().slice(5).trim());
      const real = calls.filter(Boolean);
      if (real.length) yield { type: 'tool_calls', calls: real.map((c, n) => ({ ...c, id: c.id || `call_${Date.now()}_${n}` })) };
      if (usage) yield { type: 'usage', ...usage };
    },
  };
}
export const _resetWorkingModel = () => { workingModel = undefined; };
