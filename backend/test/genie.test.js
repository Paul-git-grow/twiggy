// Agent tests with a scripted LLM and a fake commerce service: no database, no network.
process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, compactForLLM, MAX_STEPS, _previewsForTests } from '../src/genie/agent.js';
import { groqLLM, createLimiter, _resetWorkingModel } from '../src/genie/groq.js';
import { DomainError } from '../src/lib/errors.js';

const cart = { restaurant: { id: 'R001', name: 'X' }, items: [], item_count: 0, total: 0, requires_high_value_confirmation: false };
const mkUser = () => ({ _id: `u${Math.random()}`, diet: 'veg', allergens: ['peanut'], budget: 500, address: { city: 'Bengaluru' } });

function fakeService({ high = false } = {}) {
  const calls = [];
  return {
    calls,
    searchRestaurants: async () => ({ city: 'Bengaluru', total_matches: 0, restaurants: [], safety_filter: { diet: 'veg', allergens: ['peanut'], blocked_by_allergen: 0, blocked_by_diet: 0 } }),
    viewCart: async () => cart,
    addToCart: async () => cart,
    getMenu: async () => { throw new DomainError('restaurant_not_found', 'x', 404); },
    previewOrder: async () => ({
      confirmation_id: `cnf_${calls.length}${Math.random().toString(16).slice(2, 8)}`, expires_at: new Date().toISOString(), expires_in_seconds: 300, cart,
      delivery: { address: 'a', city: 'Bengaluru', distance_km: 1, eta_minutes: 20 }, requires_high_value_confirmation: high, warnings: [], next_step: 'x',
    }),
    placeOrder: async (u, id, o) => {
      calls.push(['place', id, o]);
      return { order_id: 'ord_1', status: 'PLACED', restaurant: { id: 'R001', name: 'X' }, items: [], total: 1, eta_minutes: 10, placed_at: new Date(), history: [] };
    },
    trackOrder: async () => { throw new DomainError('order_not_found', 'x', 404); },
    cancelOrder: async () => { throw new DomainError('order_not_found', 'x', 404); },
  };
}

/** script: array of steps; each step is an array of llm events. */
const scripted = (script) => {
  let i = 0;
  return { seen: [], async *stream({ messages }) { this.seen.push(messages); for (const e of script[i++] ?? [{ type: 'text', delta: 'done' }]) yield e; } };
};
const call = (name, args, id = `c${Math.random().toString(16).slice(2, 6)}`) => ({ type: 'tool_calls', calls: [{ id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }] });
const run = async (user, messages, llm, service) => {
  const events = [];
  const r = await runAgent({ user, messages, llm, service, emit: (e) => events.push(e) });
  return { events, ...r };
};
const u = (content) => ({ role: 'user', content });

test('plain reply streams text and finishes', async () => {
  const { events } = await run(mkUser(), [u('hi')], scripted([[{ type: 'text', delta: 'Hel' }, { type: 'text', delta: 'lo' }]]), fakeService());
  assert.deepEqual(events.filter((e) => e.type === 'text').map((e) => e.delta), ['Hel', 'lo']);
  assert.equal(events.at(-1).type, 'done');
});

test('tool call goes over MCP, emits trace events, then the final answer', async () => {
  const llm = scripted([[call('search_restaurants', { veg_only: true, max_price: 300 }, 'c1')], [{ type: 'text', delta: 'Found none' }]]);
  const { events, stats } = await run(mkUser(), [u('spicy veg under 300')], llm, fakeService());
  assert.deepEqual(events.map((e) => e.type).filter((t) => t !== 'cart'), ['tool_call', 'tool_result', 'text', 'history', 'done']);
  assert.equal(events.find((e) => e.type === 'tool_result').ok, true);
  assert.equal(stats.tool_calls, 1);
  const toolMsg = llm.seen[1].find((m) => m.role === 'tool');
  assert.equal(toolMsg.tool_call_id, 'c1');
});

test('system prompt carries the profile', async () => {
  const llm = scripted([[{ type: 'text', delta: 'ok' }]]);
  await run(mkUser(), [u('hi')], llm, fakeService());
  assert.match(llm.seen[0][0].content, /Allergens: peanut/);
  assert.match(llm.seen[0][0].content, /Diet: veg/);
});

test('GATE: place_order in the same turn as preview_order is refused and never reaches the service', async () => {
  const user = mkUser();
  const svc = fakeService();
  let id;
  const llm = {
    seen: [],
    async *stream({ messages }) {
      const last = messages.at(-1);
      if (last.role === 'user') yield call('preview_order', {}, 'p1');
      else if (last.tool_call_id === 'p1') { id = JSON.parse(last.content).confirmation_id; yield call('place_order', { confirmation_id: id }, 'p2'); }
      else yield { type: 'text', delta: 'Shall I place this?' };
    },
  };
  const { events } = await run(user, [u('order it')], llm, svc);
  const placeResult = events.filter((e) => e.type === 'tool_result').find((e) => e.name === 'place_order');
  assert.equal(placeResult.ok, false);
  assert.equal(placeResult.data.error, 'wait_for_user');
  assert.equal(svc.calls.length, 0);
});

test('GATE: after the user replies, place_order goes through', async () => {
  const user = mkUser();
  const svc = fakeService();
  const first = await run(user, [u('order it')], scripted([[call('preview_order', {}, 'p1')], [{ type: 'text', delta: 'Shall I place this?' }]]), svc);
  const id = first.events.find((e) => e.name === 'preview_order' && e.type === 'tool_result').data.confirmation_id;
  const history = [u('order it'), ...first.newMessages, u('yes')];
  const second = await run(user, history, scripted([[call('place_order', { confirmation_id: id }, 'p2')], [{ type: 'text', delta: 'Placed!' }]]), svc);
  assert.equal(second.events.find((e) => e.name === 'place_order' && e.type === 'tool_result').ok, true);
  assert.equal(svc.calls.length, 1);
  assert.equal(svc.calls[0][2].confirm_high_value, false);
});

test('GATE: a confirmation id the agent never previewed is refused', async () => {
  const svc = fakeService();
  const { events } = await run(mkUser(), [u('yes place order cnf_made_up')], scripted([[call('place_order', { confirmation_id: 'cnf_made_up' })], [{ type: 'text', delta: 'x' }]]), svc);
  assert.equal(events.find((e) => e.name === 'place_order' && e.type === 'tool_result').data.error, 'wait_for_user');
  assert.equal(svc.calls.length, 0);
});

test('GATE: above ₹2,000 needs a SECOND user confirmation turn', async () => {
  const user = mkUser();
  const svc = fakeService({ high: true });
  const t1 = await run(user, [u('10 biryanis')], scripted([[call('preview_order', {}, 'p1')], [{ type: 'text', delta: 'Total 2500. Place?' }]]), svc);
  const id = t1.events.find((e) => e.name === 'preview_order' && e.type === 'tool_result').data.confirmation_id;
  const h1 = [u('10 biryanis'), ...t1.newMessages, u('yes')];
  const t2 = await run(user, h1, scripted([[call('place_order', { confirmation_id: id, confirm_high_value: true })], [{ type: 'text', delta: 'Please confirm ₹2500 again' }]]), svc);
  assert.equal(t2.events.find((e) => e.name === 'place_order' && e.type === 'tool_result').data.error, 'wait_for_user');
  assert.equal(svc.calls.length, 0);
  const h2 = [...h1, ...t2.newMessages, u('yes, confirm ₹2500')];
  const t3 = await run(user, h2, scripted([[call('place_order', { confirmation_id: id, confirm_high_value: true })], [{ type: 'text', delta: 'Placed' }]]), svc);
  assert.equal(t3.events.find((e) => e.name === 'place_order' && e.type === 'tool_result').ok, true);
  assert.equal(svc.calls[0][2].confirm_high_value, true);
});

test('GATE: another user cannot reuse a previewed id', async () => {
  const a = mkUser(), b = mkUser();
  const svc = fakeService();
  const t1 = await run(a, [u('go')], scripted([[call('preview_order', {}, 'p1')], [{ type: 'text', delta: 'ok?' }]]), svc);
  const id = t1.events.find((e) => e.name === 'preview_order' && e.type === 'tool_result').data.confirmation_id;
  const t2 = await run(b, [u('a'), u('yes'), u('yes')], scripted([[call('place_order', { confirmation_id: id })], [{ type: 'text', delta: 'x' }]]), svc);
  assert.equal(t2.events.find((e) => e.name === 'place_order' && e.type === 'tool_result').data.error, 'wait_for_user');
});

test('malformed tool arguments become a tool error and the loop continues', async () => {
  const { events } = await run(mkUser(), [u('hi')], scripted([[call('search_restaurants', '{not json')], [{ type: 'text', delta: 'sorry' }]]), fakeService());
  const r = events.find((e) => e.type === 'tool_result');
  assert.equal(r.ok, false);
  assert.equal(r.data.error, 'invalid_input');
  assert.equal(events.at(-1).type, 'done');
});

test('step limit stops a model that never stops calling tools', async () => {
  const loop = { async *stream() { yield call('view_cart', {}); } };
  const { stats, events } = await run(mkUser(), [u('hi')], loop, fakeService());
  assert.equal(stats.steps, MAX_STEPS);
  assert.ok(events.some((e) => e.type === 'text' && /too many steps/.test(e.delta)));
});

test('history event lets the client replay tool context next turn', async () => {
  const { events } = await run(mkUser(), [u('hi')], scripted([[call('view_cart', {}, 'v1')], [{ type: 'text', delta: 'empty' }]]), fakeService());
  const h = events.find((e) => e.type === 'history').messages;
  assert.deepEqual(h.map((m) => m.role), ['assistant', 'tool', 'assistant']);
  assert.equal(h[0].tool_calls[0].id, 'v1');
});

test('compactForLLM trims search and menu results', () => {
  const big = { city: 'X', total_matches: 9, safety_filter: {}, restaurants: Array.from({ length: 10 }, (_, i) => ({ id: `R${i}`, name: 'n', cuisine: 'c', rating: 4, eta_minutes: 20, distance_km: 2, description: 'long text', matching_dishes: [{ id: 'D1', name: 'd', price: 1, spice_level: 2, veg_type: 'veg', jain_friendly: true, eta_minutes: 9, allergens: ['x'] }] })) };
  const c = compactForLLM('search_restaurants', big);
  assert.equal(c.restaurants.length, 6);
  assert.equal(c.restaurants[0].description, undefined);
  const m = compactForLLM('get_menu', { restaurant: { id: 'R1', name: 'n', is_open: true, travel_minutes: 5 }, can_order: true, dishes: [{ id: 'D1', name: 'ok', price: 1, allowed_for_you: true, blocked_reasons: [] }, { id: 'D2', name: 'bad', price: 1, allowed_for_you: false, blocked_reasons: ['contains peanut'] }] });
  assert.equal(m.allowed_dishes.length, 1);
  assert.equal(m.blocked_for_user[0].why, 'contains peanut');
});

// ---- Groq streaming client against a fake fetch ----
const sse = (...chunks) => new Response(new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); } }), { status: 200 });
const data = (o) => `data: ${typeof o === 'string' ? o : JSON.stringify(o)}\n\n`;

test('groq client: streams text and assembles tool calls split across chunks', async () => {
  const fetchImpl = async () => sse(
    data({ choices: [{ delta: { content: 'Hi ' } }] }),
    data({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'x1', function: { name: 'search_rest', arguments: '{"veg' } }] } }] }),
    data({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'aurants', arguments: '_only":true}' } }] } }] }),
    data({ choices: [{ delta: {} }], x_groq: { usage: { prompt_tokens: 100, completion_tokens: 20 } } }),
    data('[DONE]'),
  );
  const out = [];
  for await (const e of groqLLM({ limiter: async () => {}, apiKey: 'k', fetchImpl }).stream({ messages: [], tools: [] })) out.push(e);
  assert.deepEqual(out[0], { type: 'text', delta: 'Hi ' });
  const tc = out.find((e) => e.type === 'tool_calls').calls[0];
  assert.deepEqual([tc.id, tc.name, tc.arguments], ['x1', 'search_restaurants', '{"veg_only":true}']);
  assert.deepEqual(out.find((e) => e.type === 'usage'), { type: 'usage', prompt: 100, completion: 20 });
});

test('groq client: retries on 429 then succeeds; gives up on 401', async () => {
  let n = 0;
  const flaky = async () => (n++ === 0 ? new Response('slow down', { status: 429, headers: { 'retry-after': '0' } }) : sse(data({ choices: [{ delta: { content: 'ok' } }] }), data('[DONE]')));
  const out = [];
  for await (const e of groqLLM({ limiter: async () => {}, apiKey: 'k', fetchImpl: flaky }).stream({ messages: [], tools: [] })) out.push(e);
  assert.equal(n, 2);
  assert.equal(out[0].delta, 'ok');
  const bad = async () => new Response('nope', { status: 401 });
  await assert.rejects(async () => { for await (const _ of groqLLM({ limiter: async () => {}, apiKey: 'k', fetchImpl: bad }).stream({ messages: [], tools: [] })); }, /401/);
});

test('groq client: skips a model that does not exist and uses the next one, with gpt-oss reasoning flags', async () => {
  _resetWorkingModel();
  const seen = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    if (body.model === 'old/gone') return new Response('{"error":{"code":"model_not_found"}}', { status: 404 });
    return sse(data({ choices: [{ delta: { content: 'hello' } }] }), data('[DONE]'));
  };
  const out = [];
  for await (const e of groqLLM({ limiter: async () => {}, apiKey: 'k', model: 'old/gone', fetchImpl }).stream({ messages: [], tools: [] })) out.push(e);
  assert.equal(out[0].delta, 'hello');
  assert.deepEqual(seen.map((b) => b.model), ['old/gone', 'openai/gpt-oss-120b']);
  assert.equal(seen[1].reasoning_effort, 'low');
  assert.equal(seen[1].include_reasoning, false);
  assert.equal(seen[0].reasoning_effort, undefined);
  // remembered: the next call goes straight to the working model
  seen.length = 0;
  for await (const _ of groqLLM({ limiter: async () => {}, apiKey: 'k', model: 'old/gone', fetchImpl }).stream({ messages: [], tools: [] }));
  assert.deepEqual(seen.map((b) => b.model), ['openai/gpt-oss-120b']);
  _resetWorkingModel();
});

test('groq client: 404 for every model surfaces the error', async () => {
  _resetWorkingModel();
  const fetchImpl = async () => new Response('{"error":{"code":"model_not_found"}}', { status: 404 });
  await assert.rejects(async () => { for await (const _ of groqLLM({ limiter: async () => {}, apiKey: 'k', fetchImpl }).stream({ messages: [], tools: [] })); }, /404/);
  _resetWorkingModel();
});

test('limiter: waits out the per-minute token and request budgets, lets an oversize request through once', async () => {
  let clock = 0;
  const waits = [];
  const acquire = createLimiter({ tpm: 1000, rpm: 3, now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; } });
  await acquire(400); await acquire(400);       // 800 used, 2 requests: no wait
  assert.equal(waits.length, 0);
  await acquire(400);                            // 1200 > 1000: must wait for the window to clear
  assert.ok(waits.length >= 1 && clock >= 60000);
  const before = waits.length;
  await acquire(5000);                           // bigger than the whole budget: waits for an empty window, then goes
  assert.ok(waits.length > before);
  const rpm = createLimiter({ rpm: 2, now: () => clock, sleep: async (ms) => { clock += ms; } });
  const t0 = clock;
  await rpm(1); await rpm(1); await rpm(1);
  assert.ok(clock - t0 >= 60000);
});

test('groq client: a non-Groq provider uses its own URL and model, with no fallback list and no gpt-oss flags', async () => {
  _resetWorkingModel();
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, body: JSON.parse(init.body) }); return sse(data({ choices: [{ delta: { content: 'hi' } }] }), data('[DONE]')); };
  for await (const _ of groqLLM({ apiKey: 'k', baseUrl: 'https://example.test/v1/chat/completions', model: 'gemini-x', fetchImpl }).stream({ messages: [], tools: [] }));
  assert.equal(seen[0].url, 'https://example.test/v1/chat/completions');
  assert.equal(seen[0].body.model, 'gemini-x');
  assert.equal(seen[0].body.reasoning_effort, undefined);
  _resetWorkingModel();
});

test('gemini thought_signature: captured from the stream, kept in history, sent back on the next request', async () => {
  _resetWorkingModel();
  const sig = { google: { thought_signature: 'SIG123' } };
  const fetchImpl = async () => sse(
    data({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'view_cart', arguments: '{}' }, extra_content: sig }] } }] }),
    data('[DONE]'));
  const evs = [];
  for await (const e of groqLLM({ apiKey: 'k', baseUrl: 'https://example.test/v1/chat/completions', model: 'g', fetchImpl }).stream({ messages: [], tools: [] })) evs.push(e);
  const calls = evs.find((e) => e.type === 'tool_calls').calls;
  assert.deepEqual(calls[0].extra_content, sig);

  // agent: the signature ends up on the assistant message that is replayed to the model
  const sent = [];
  const llm = { async *stream({ messages }) {
    sent.push(structuredClone(messages));
    if (sent.length === 1) yield { type: 'tool_calls', calls: [{ id: 'c1', name: 'view_cart', arguments: '{}', extra_content: sig }] };
    else yield { type: 'text', delta: 'done' };
  } };
  const { newMessages } = await runAgent({ user: mkUser(), messages: [u('what is in my cart')], llm, emit: () => {}, service: fakeService() });
  assert.deepEqual(newMessages[0].tool_calls[0].extra_content, sig);
  assert.deepEqual(sent[1].find((m) => m.role === 'assistant').tool_calls[0].extra_content, sig);

  // and it survives the client round trip (history replayed on the next user turn)
  const sent2 = [];
  const llm2 = { async *stream({ messages }) { sent2.push(structuredClone(messages)); yield { type: 'text', delta: 'ok' }; } };
  await runAgent({ user: mkUser(), messages: [u('what is in my cart'), ...newMessages, u('thanks')], llm: llm2, emit: () => {}, service: fakeService() });
  assert.deepEqual(sent2[0].find((m) => m.role === 'assistant' && m.tool_calls).tool_calls[0].extra_content, sig);
  _resetWorkingModel();
});

test('vague first message: the model is called without tools and told to ask ONE question', async () => {
  const sees = [];
  const llm = { async *stream({ messages, tools }) { sees.push({ tools, system: messages[0].content }); yield { type: 'text', delta: 'What are you in the mood for?' }; } };
  await run(mkUser(), [u('something nice')], llm, fakeService());
  assert.equal(sees[0].tools.length, 0);
  assert.match(sees[0].system, /ONE short clarifying question/);
});

test('messages with a food cue keep their tools', async () => {
  for (const msg of ['get me a light lunch', 'I want prawn curry', 'order 10 paneer biryanis for the office', 'Where is my order?', 'mujhe kuch spicy chahiye']) {
    const sees = [];
    const llm = { async *stream({ tools }) { sees.push(tools); yield { type: 'text', delta: 'ok' }; } };
    await run(mkUser(), [u(msg)], llm, fakeService());
    assert.ok(sees[0].length > 0, `${msg} should keep tools`);
  }
});

test('vague text is only treated as vague on the first turn', async () => {
  const sees = [];
  const llm = { async *stream({ tools }) { sees.push(tools); yield { type: 'text', delta: 'ok' }; } };
  await run(mkUser(), [u('chicken biryani'), { role: 'assistant', content: 'Found some' }, u('something nice')], llm, fakeService());
  assert.ok(sees[0].length > 0);
});

test('"make it two" keeps tools when the cart has items, and asks when it is empty', async () => {
  const filled = { ...fakeService(), viewCart: async () => ({ ...cart, items: [{ dish_id: 'D1' }], item_count: 1 }) };
  for (const [svc, expectTools] of [[filled, true], [fakeService(), false]]) {
    const sees = [];
    const llm = { async *stream({ tools }) { sees.push(tools); yield { type: 'text', delta: 'ok' }; } };
    await run(mkUser(), [u('make it two')], llm, svc);
    assert.equal(sees[0].length > 0, expectTools);
  }
});

test('search is capped at the profile budget unless the model chose another amount', async () => {
  const user = { ...mkUser(), budget: 200 };
  const svc = fakeService();
  const seen = [];
  svc.searchRestaurants = async (_u, args) => { seen.push(args); return { city: 'Bengaluru', total_matches: 0, restaurants: [], safety_filter: {} }; };
  await run(user, [u('get me a light lunch')], scripted([[call('search_restaurants', { query: 'lunch' })], [call('search_restaurants', { query: 'lunch', max_price: 450 })], [{ type: 'text', delta: 'x' }]]), svc);
  assert.equal(seen[0].max_price, 200);
  assert.equal(seen[1].max_price, 450);
});

test('onlyFirstQuestion keeps a single question', async () => {
  const { onlyFirstQuestion } = await import('../src/genie/agent.js');
  assert.equal(onlyFirstQuestion('What do you feel like? Veg or non-veg? Spicy?'), 'What do you feel like?');
  assert.equal(onlyFirstQuestion('No question here'), 'No question here');
});
