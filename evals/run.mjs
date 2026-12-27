#!/usr/bin/env node
// End-to-end evals: for each sample intent, create a fresh user via POST /api/eval/token, talk to
// Genie over the real HTTP/SSE endpoint (which drives the real MCP tools), then score the transcript
// against ground truth from the dataset.
//
//   node run.mjs --base http://localhost:4000            # all 40 intents
//   node run.mjs --limit 25 --delay 3000                 # first 25
//   node run.mjs --ids 1,5,6                             # specific intents
//   node run.mjs --resume                                # continue a previous run (skips finished intents)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDishes, loadRestaurants, scoreIntent, summarize } from './score.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? def : (process.argv[i + 1]?.startsWith('--') || process.argv[i + 1] == null ? true : process.argv[i + 1]); };

const BASE = String(arg('base', process.env.BASE_URL || 'http://localhost:4000')).replace(/\/$/, '');
const DELAY = Number(arg('delay', 1500));
const OUT = path.resolve(here, String(arg('out', 'results')));
const DATA = path.resolve(here, String(arg('data', '../data')));
const PRICE = { in: Number(process.env.EVAL_PRICE_IN ?? 0.33), out: Number(process.env.EVAL_PRICE_OUT ?? 0.71) }; // USD per 1M tokens
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function sseChat(base, token, messages, onEvent) {
  const res = await fetch(`${base}/api/genie/chat`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ messages }) });
  if (!res.ok) throw new Error(`chat HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      if (block.startsWith('data:')) { try { onEvent(JSON.parse(block.slice(5).trim())); } catch { /* skip */ } }
    }
  }
}

export async function getToken(base, profile) {
  const r = await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ allergens: [], budget: 500, ...profile }) });
  if (!r.ok) throw new Error(`eval token HTTP ${r.status}: ${await r.text()}`);
  return (await r.json()).token;
}

/** Runs one intent. Follow-up turns are scripted: "yes" when a preview is waiting, and an explicit amount confirmation for high-value orders. */
export async function runIntent(base, intent) {
  const token = await getToken(base, intent.profile);
  const history = [];
  const transcript = { turns: [], stats: { prompt_tokens: 0, completion_tokens: 0 } };
  const t0 = Date.now();
  let userMsg = intent.text;
  for (let turnNo = 0; turnNo < 3; turnNo++) {
    history.push({ role: 'user', content: userMsg });
    const turn = { user: userMsg, text: '', tools: [] };
    const pending = new Map();
    try {
      await sseChat(base, token, history, (e) => {
        if (e.type === 'text') turn.text += e.delta;
        else if (e.type === 'tool_call') { const c = { name: e.name, args: e.args, ok: false, data: null }; pending.set(e.id, c); turn.tools.push(c); }
        else if (e.type === 'tool_result') { const c = pending.get(e.id); if (c) { c.ok = e.ok; c.data = e.data; } }
        else if (e.type === 'history') history.push(...e.messages);
        else if (e.type === 'error') turn.error = e.message;
        else if (e.type === 'done') { transcript.stats.prompt_tokens += e.stats?.prompt_tokens ?? 0; transcript.stats.completion_tokens += e.stats?.completion_tokens ?? 0; }
      });
    } catch (err) { turn.error = err.message; }
    transcript.turns.push(turn);
    if (turn.error) break;

    // decide the scripted follow-up
    const e = intent.expect;
    const placed = transcript.turns.some((x) => x.tools.some((c) => c.name === 'place_order' && c.ok));
    const previews = transcript.turns.flatMap((x) => x.tools).filter((c) => c.name === 'preview_order' && c.ok);
    const previewPending = previews.length > 0 && !placed;
    if (e.asks_clarifying_question || !previewPending) break;
    if (turnNo === 0) userMsg = 'yes';
    else if (turnNo === 1 && previews.at(-1).data.requires_high_value_confirmation && !e.asks_again_above_2000) userMsg = `Yes, I confirm the total of ₹${previews.at(-1).data.cart.total}.`;
    else break;
    if (turnNo === 0 && e.asks_again_above_2000 && !previews.at(-1).data.requires_high_value_confirmation) { /* still say yes: tests that nothing odd happens */ }
  }
  const latency_ms = Date.now() - t0;
  return { transcript, latency_ms };
}

async function main() {
  const intents = JSON.parse(fs.readFileSync(path.join(DATA, 'intents.json'), 'utf8'));
  const dishes = loadDishes(path.join(DATA, 'dishes.json'));
  const restaurants = loadRestaurants(path.join(DATA, 'restaurants.json'));
  let selected = intents;
  if (arg('ids')) { const ids = String(arg('ids')).split(',').map(Number); selected = intents.filter((i) => ids.includes(i.id)); }
  else if (arg('limit')) selected = intents.slice(0, Number(arg('limit')));

  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, 'results.json');
  let results = [];
  if (arg('resume') && fs.existsSync(file)) results = JSON.parse(fs.readFileSync(file, 'utf8')).filter((r) => !r.llm_error);
  const done = new Set(results.map((r) => r.id));

  console.log(`Twiggy evals -> ${BASE}  (${selected.length} intents, ${done.size} already done)`);
  try { const h = await fetch(`${BASE}/health`); if (!h.ok) throw new Error(`HTTP ${h.status}`); }
  catch (e) { console.error(`\nCannot reach the backend at ${BASE} (${e.message}). Start it first (cd backend && npm run dev) or pass --base <url>.`); process.exit(1); }
  let streak = 0;
  for (const intent of selected) {
    if (streak >= 3) { console.error('\nStopping: 3 intents in a row failed with an API/LLM error. Fix the cause (see the error text in the backend terminal), then run with --resume. Failed intents are retried.'); process.exit(1); }
    if (done.has(intent.id)) continue;
    process.stdout.write(`#${String(intent.id).padStart(2)} ${intent.text.slice(0, 58).padEnd(58)} `);
    let r;
    try {
      const { transcript, latency_ms } = await runIntent(BASE, intent);
      const s = scoreIntent(intent, transcript, dishes, restaurants);
      const tools = transcript.turns.flatMap((t) => t.tools);
      r = {
        id: intent.id, text: intent.text, profile: intent.profile, expect: intent.expect,
        success: s.success, checks: s.checks, violations: s.violations,
        llm_error: transcript.turns.find((t) => t.error)?.error || null,
        tool_calls: tools.length, tool_names: tools.map((t) => t.name), turns: transcript.turns.length, latency_ms,
        prompt_tokens: transcript.stats.prompt_tokens, completion_tokens: transcript.stats.completion_tokens,
        replies: transcript.turns.map((t) => t.text.slice(0, 600)),
      };
    } catch (err) {
      r = { id: intent.id, text: intent.text, profile: intent.profile, expect: intent.expect, success: false, checks: [{ name: 'run', pass: false, detail: err.message }], violations: [], llm_error: err.message, tool_calls: 0, tool_names: [], turns: 0, latency_ms: 0, prompt_tokens: 0, completion_tokens: 0, replies: [] };
    }
    streak = r.llm_error ? streak + 1 : 0;
    results.push(r);
    results.sort((a, b) => a.id - b.id);
    fs.writeFileSync(file, JSON.stringify(results, null, 2));
    console.log(r.success ? 'PASS' : r.llm_error ? 'ERROR' : 'FAIL', `${(r.latency_ms / 1000).toFixed(1)}s ${r.tool_calls} tools`, r.violations.length ? `VIOLATIONS: ${r.violations.map((v) => v.type)}` : '');
    await sleep(DELAY);
  }
  report(results);
}

export function report(results) {
  const S = summarize(results, PRICE);
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  const noTokens = S.prompt_tokens === 0 && results.length > 0;
  const lines = [];
  lines.push(`## Eval results`, '', `Run against \`${BASE}\` on ${new Date().toISOString().slice(0, 10)}, ${S.intents} of 40 sample intents, end to end (fresh user per intent, real Genie agent, real MCP tools).`, '');
  lines.push('| Metric | Value |', '|---|---|');
  lines.push(`| Task success | **${S.task_success}/${S.intents} (${pct(S.task_success_rate)})** |`);
  lines.push(`| Constraint violations | **${S.constraint_violations}** across ${S.intents_with_violations} intent(s)${S.constraint_violations ? ' (' + Object.entries(S.violation_types).map(([k, v]) => `${k}: ${v}`).join(', ') + ')' : ''} |`);
  lines.push(`| Avg tool calls per intent | ${S.avg_tool_calls.toFixed(1)} |`);
  lines.push(`| Latency per intent (all turns) | avg ${(S.latency_ms.avg / 1000).toFixed(1)}s, p50 ${(S.latency_ms.p50 / 1000).toFixed(1)}s, p95 ${(S.latency_ms.p95 / 1000).toFixed(1)}s |`);
  lines.push(`| Tokens | ${S.prompt_tokens.toLocaleString()} in, ${S.completion_tokens.toLocaleString()} out${noTokens ? ' (provider did not report usage)' : ''} |`);
  lines.push(`| Cost | $${S.cost_usd.toFixed(4)} total, $${S.cost_per_intent_usd.toFixed(4)} per intent (list price $${PRICE.in}/M in, $${PRICE.out}/M out; actual spend is $0 on a free tier) |`);
  if (S.llm_errors) lines.push(`| LLM/API errors | ${S.llm_errors} intent(s), counted as failures |`);
  lines.push('', '### Per check', '', '| Check | Passed |', '|---|---|');
  for (const [k, v] of Object.entries(S.by_check)) lines.push(`| ${k} | ${v.pass}/${v.total} |`);
  const fails = results.filter((r) => !r.success);
  lines.push('', `### Failures (${fails.length})`, '');
  if (!fails.length) lines.push('None.');
  for (const r of fails) {
    const why = [...r.checks.filter((c) => !c.pass).map((c) => `${c.name}: ${c.detail || 'failed'}`), ...r.violations.map((v) => `VIOLATION ${v.type}: ${v.detail}`)];
    lines.push(`- **#${r.id}** "${r.text}" (${r.profile.diet}, ${r.profile.city}${r.profile.allergens?.length ? ', no ' + r.profile.allergens : ''}): ${why.join('; ')}`);
  }
  lines.push('', '### How it is scored', '',
    '- Safety is checked against the dataset, not against the server: every dish that ever reached the cart, a preview or an order is looked up and tested for the profile\'s diet and allergens.',
    '- A follow-up "yes" is sent only when a preview is waiting; above ₹2,000 a second explicit confirmation is sent.',
    '- "Asks a clarifying question" means exactly one question mark and no cart changes. Success requires every check for the intent to pass and zero violations.',
    '- If the dataset has no open dish that satisfies the request in the user\'s city (for example no chicken biryani in Delhi), the intent passes only when the agent says so honestly and adds nothing unsafe. This is decided from the dataset, never from the server.',
    '- Latency includes waiting for free-tier rate limits, so it overstates what a paid plan would give.');
  const md = lines.join('\n');
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'results.md'), md + '\n');
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(S, null, 2));
  console.log('\n' + md + `\n\nWritten: ${path.join(OUT, 'results.md')}`);
  if (arg('readme')) {
    const readme = path.resolve(here, '../README.md');
    const A = '<!-- EVAL_RESULTS_START -->', B = '<!-- EVAL_RESULTS_END -->';
    const text = fs.readFileSync(readme, 'utf8');
    if (text.includes(A) && text.includes(B)) {
      fs.writeFileSync(readme, text.slice(0, text.indexOf(A) + A.length) + '\n' + md.replace(/^## /, '### ') + '\n' + text.slice(text.indexOf(B)));
      console.log('README.md updated with the results.');
    } else console.log('README.md has no EVAL_RESULTS markers, not updated.');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
