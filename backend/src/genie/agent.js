// Genie agent loop. The LLM only ever acts through the same MCP tools external clients use
// (connected over an in-memory MCP transport). On top of the server-side guarantees, two rules
// are enforced here in code, not in the prompt:
//   1. place_order is refused unless the confirmation_id was produced by preview_order in an
//      EARLIER user turn (the user had a chance to say yes).
//   2. For totals above ₹2,000 that gap must be two user turns (an explicit second confirmation).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildMcpServer } from '../mcp/server.js';
import * as commerce from '../lib/commerce.js';
import { buildSystemPrompt } from './prompt.js';
import { getPreferences, preferencesPrompt } from '../lib/preferences.js';

export const MAX_STEPS = 8;
const CART_TOOLS = new Set(['add_to_cart', 'place_order', 'preview_order', 'cancel_order']);

// confirmation key -> { turn, highValue, at }. Process memory on purpose: if the server
// restarts the gate fails closed and the agent simply previews again.
const previews = new Map();
const key = (user, id) => `${user._id}:${id}`;
function prune() {
  const cutoff = Date.now() - 3600_000;
  for (const [k, v] of previews) if (v.at < cutoff) previews.delete(k);
}
export const _previewsForTests = previews;

/** Shrinks tool results before they go back into the model context (free-tier token limits). */
export function compactForLLM(name, data) {
  if (!data || typeof data !== 'object') return data;
  const dish = (d) => ({ id: d.id, name: d.name, price: d.price, spice: d.spice_level, veg: d.veg_type, jain: d.jain_friendly || undefined, eta: d.eta_minutes });
  if (name === 'search_restaurants') {
    return {
      city: data.city, total_matches: data.total_matches, safety_filter: data.safety_filter,
      restaurants: (data.restaurants || []).slice(0, 6).map((r) => ({
        id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, eta_minutes: r.eta_minutes, distance_km: r.distance_km,
        dishes: (r.matching_dishes || []).map(dish),
      })),
    };
  }
  if (name === 'get_menu') {
    const ok = (data.dishes || []).filter((d) => d.allowed_for_you);
    return {
      restaurant: { id: data.restaurant.id, name: data.restaurant.name, is_open: data.restaurant.is_open, eta_note: `${data.restaurant.travel_minutes} min travel` },
      can_order: data.can_order,
      allowed_dishes: ok.slice(0, 30).map(dish),
      blocked_for_user: (data.dishes || []).filter((d) => !d.allowed_for_you).slice(0, 15).map((d) => ({ name: d.name, why: d.blocked_reasons?.[0] })),
    };
  }
  return data;
}

export function toOpenAITools(tools) {
  return tools.map((t) => {
    const { $schema, ...parameters } = t.inputSchema || { type: 'object', properties: {} };
    return { type: 'function', function: { name: t.name, description: t.description, parameters } };
  });
}

const parseResult = (res) => {
  const text = res.content?.[0]?.text ?? '';
  if (res.isError) {
    try { return { ok: false, data: JSON.parse(text) }; } catch { return { ok: false, data: { error: 'invalid_input', message: text } }; }
  }
  return { ok: true, data: res.structuredContent ?? (() => { try { return JSON.parse(text); } catch { return { text }; } })() };
};

// Provider metadata that must round-trip with a tool call (Gemini's thought_signature). Only a small plain object is kept.
function safeExtra(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return {};
  try { const j = JSON.stringify(x); return j.length <= 60000 ? { extra_content: JSON.parse(j) } : {}; } catch { return {}; }
}

// A first message with no food cue at all ("something nice") must be answered with ONE clarifying question.
// Small models tend to guess instead, so this is enforced in code: that single LLM call runs without tools.
const FOOD_CUE = /(\d|₹|\b(rs|inr|veg|nonveg|non-veg|jain|egg|eggs|chicken|mutton|fish|prawn|prawns|paneer|biryani|biriyani|pizza|burger|dosa|idli|curry|rice|roti|naan|thali|meal|lunch|dinner|breakfast|brunch|snack|snacks|food|dish|dishes|hungry|spicy|sweet|dessert|cheap|light|healthy|restaurant|restaurants|cafe|order|reorder|track|cancel|status|cart|where|menu|suggest|recommend|usual|again|deliver|delivery|under|below|within|khana|bhook|bhookh|saapadu|sapadu|pasi|yes|no|ok|okay|hello|hi)\b)/i;
export function isVagueOpening(text) {
  const t = String(text || '').trim();
  return t.length > 0 && t.split(/\s+/).length <= 6 && !FOOD_CUE.test(t);
}
/** Keeps the reply to ONE question: everything up to and including the first '?' (code-level, not trusting the model). */
export function onlyFirstQuestion(text) {
  const t = String(text || '').trim();
  const i = t.indexOf('?');
  return i === -1 ? t : t.slice(0, i + 1).trim();
}

const ASK_ONE_HINT = 'The user\'s message has no food cue at all. Do NOT call any tool. Reply with exactly ONE short clarifying question about what they feel like eating (you may give 2 or 3 quick examples inside that single question). Do not add anything else.';

function cleanHistory(messages) {
  const out = [];
  for (const m of messages.slice(-60)) {
    if (m.role === 'user' && typeof m.content === 'string') out.push({ role: 'user', content: m.content.slice(0, 4000) });
    else if (m.role === 'assistant') {
      const msg = { role: 'assistant', content: typeof m.content === 'string' ? m.content.slice(0, 6000) : null };
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        msg.tool_calls = m.tool_calls.map((c) => ({ id: String(c.id), type: 'function', function: { name: String(c.function?.name), arguments: String(c.function?.arguments ?? '{}') }, ...safeExtra(c.extra_content) }));
      }
      out.push(msg);
    } else if (m.role === 'tool' && typeof m.content === 'string' && m.tool_call_id) {
      out.push({ role: 'tool', tool_call_id: String(m.tool_call_id), content: m.content.slice(0, 5000) });
    }
  }
  // Drop a leading orphan tool/assistant-tool fragment that a trim may have cut in half.
  while (out.length && (out[0].role === 'tool' || (out[0].role === 'assistant' && out[0].tool_calls))) out.shift();
  return out;
}

/**
 * @param {object} o
 * @param {object} o.user      Mongoose user document
 * @param {Array}  o.messages  conversation so far, ending with the new user message
 * @param {object} o.llm       { stream({messages, tools, signal}) }
 * @param {(evt: object) => void} o.emit
 * @param {object} [o.service] commerce service (injectable for tests)
 */
export async function runAgent({ user, messages, llm, emit, service = commerce, signal }) {
  prune();
  const history = cleanHistory(messages);
  const userTurns = history.filter((m) => m.role === 'user').length;
  const newMessages = [];
  const stats = { steps: 0, tool_calls: 0, prompt_tokens: 0, completion_tokens: 0, tool_names: [] };

  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const server = buildMcpServer(user, service);
  const client = new Client({ name: 'genie', version: '1.0.0' });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);

  try {
    const tools = toOpenAITools((await client.listTools()).tools);
    let prefsText = '';
    try { prefsText = preferencesPrompt(await (service.getPreferences ? service.getPreferences(user) : getPreferences(user))); } catch { /* memory is optional */ }
    const convo = [{ role: 'system', content: buildSystemPrompt(user, { prefsText }) }, ...history];
    let vague = false;
    try { vague = userTurns === 1 && isVagueOpening(history.at(-1)?.content) && !((await service.viewCart(user))?.item_count > 0); } catch { /* not vague if we cannot tell */ }

    let addedOk = false, previewedNow = false, endedNormally = false;
    for (let step = 0; step < MAX_STEPS; step++) {
      if (signal?.aborted) break;
      stats.steps++;
      let text = '';
      let calls = [];
      const askOnly = vague && step === 0;
      const stepMessages = askOnly ? convo.map((m, i) => (i === 0 ? { ...m, content: `${m.content}\n\n${ASK_ONE_HINT}` } : m)) : convo;
      for await (const ev of llm.stream({ messages: stepMessages, tools: askOnly ? [] : tools, signal })) {
        if (ev.type === 'text') { text += ev.delta; if (!askOnly) emit({ type: 'text', delta: ev.delta }); }
        else if (ev.type === 'tool_calls') calls = ev.calls;
        else if (ev.type === 'usage') { stats.prompt_tokens += ev.prompt; stats.completion_tokens += ev.completion; }
      }

      if (askOnly) { text = onlyFirstQuestion(text); if (text) emit({ type: 'text', delta: text }); }
      const assistant = { role: 'assistant', content: text || null };
      if (calls.length) assistant.tool_calls = calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' }, ...safeExtra(c.extra_content) }));
      convo.push(assistant);
      newMessages.push(assistant);
      if (!calls.length) { endedNormally = !askOnly; break; }

      for (const call of calls) {
        stats.tool_calls++;
        stats.tool_names.push(call.name);
        let args;
        try { args = call.arguments ? JSON.parse(call.arguments) : {}; } catch { args = null; }
        // The profile budget is the default ceiling: searches are capped at it unless the model (i.e. the user) chose another amount.
        if (call.name === 'search_restaurants' && args && typeof args === 'object' && args.max_price == null && user.budget > 0) args = { ...args, max_price: user.budget };
        emit({ type: 'tool_call', id: call.id, name: call.name, args: args ?? call.arguments });

        let result;
        if (args === null || typeof args !== 'object') {
          result = { ok: false, data: { error: 'invalid_input', message: 'Tool arguments were not valid JSON. Call the tool again with a valid JSON object.' } };
        } else if (call.name === 'place_order') {
          result = await guardedPlaceOrder(client, user, args, userTurns);
        } else {
          result = parseResult(await client.callTool({ name: call.name, arguments: args }));
          if (call.name === 'preview_order' && result.ok) {
            previews.set(key(user, result.data.confirmation_id), { turn: userTurns, highValue: !!result.data.requires_high_value_confirmation, at: Date.now() });
          }
        }
        if (call.name === 'add_to_cart' && result.ok) addedOk = true;
        if (call.name === 'preview_order' && result.ok) previewedNow = true;
        if (call.name === 'place_order' && result.ok) previews.delete(key(user, args.confirmation_id));

        emit({ type: 'tool_result', id: call.id, name: call.name, ok: result.ok, data: result.data });
        const toolMsg = { role: 'tool', tool_call_id: call.id, content: JSON.stringify(compactForLLM(call.name, result.data)).slice(0, 5000) };
        convo.push(toolMsg);
        newMessages.push(toolMsg);

        if (CART_TOOLS.has(call.name)) {
          try { emit({ type: 'cart', cart: await service.viewCart(user) }); } catch { /* cart panel refreshes on next load */ }
        }
      }
      if (step === MAX_STEPS - 1) {
        const msg = 'I am taking too many steps on this. Could you tell me a bit more precisely what you would like?';
        emit({ type: 'text', delta: msg });
        newMessages.push({ role: 'assistant', content: msg });
      }
    }
    // Safety net in code: an item was put in the cart but the model ended the turn without a preview
    // (for example it stopped to talk about the budget). The user must still see the summary and can say yes or no.
    if (addedOk && !previewedNow && endedNormally && !signal?.aborted) {
      try {
        const res = parseResult(await client.callTool({ name: 'preview_order', arguments: {} }));
        if (res.ok) {
          const id = `auto_${Date.now().toString(36)}`;
          stats.tool_calls++; stats.tool_names.push('preview_order');
          emit({ type: 'tool_call', id, name: 'preview_order', args: {} });
          previews.set(key(user, res.data.confirmation_id), { turn: userTurns, highValue: !!res.data.requires_high_value_confirmation, at: Date.now() });
          emit({ type: 'tool_result', id, name: 'preview_order', ok: true, data: res.data });
          try { emit({ type: 'cart', cart: await service.viewCart(user) }); } catch { /* refreshes later */ }
          const c = res.data.cart;
          const lines = c.items.map((i) => `${i.quantity} x ${i.name} (₹${i.line_total})`).join(', ');
          const warn = (res.data.warnings || []).length ? ` Note: ${res.data.warnings.join(' ')}` : '';
          const ask = res.data.requires_high_value_confirmation ? `This is above ₹2,000, so I will ask you to confirm the amount again. Shall I place this order?` : 'Shall I place this order?';
          const msg = `Here is your order summary from ${c.restaurant?.name ?? 'the restaurant'}: ${lines}. Total ₹${c.total}, arriving in about ${res.data.delivery?.eta_minutes} min.${warn} ${ask}`;
          emit({ type: 'text', delta: `\n\n${msg}` });
          newMessages.push({ role: 'assistant', content: `${msg} [preview ready, confirmation_id: ${res.data.confirmation_id}]` });
        }
      } catch { /* the model's own reply stands */ }
    }
  } finally {
    await client.close().catch(() => {});
    await server.close().catch(() => {});
  }
  emit({ type: 'history', messages: newMessages });
  emit({ type: 'done', stats });
  return { newMessages, stats };
}

async function guardedPlaceOrder(client, user, args, userTurns) {
  const rec = previews.get(key(user, args.confirmation_id));
  const wait = (message) => ({ ok: false, data: { error: 'wait_for_user', message } });
  if (!rec) {
    return wait('That confirmation_id was not produced by preview_order in this conversation. Call preview_order, show the summary and wait for the user to say yes.');
  }
  const needed = rec.turn + (rec.highValue ? 2 : 1);
  if (userTurns < needed) {
    return wait(rec.highValue
      ? 'This order is above ₹2,000. First show the preview and wait for yes, then ask the user to confirm the exact amount a second time, and only call place_order (with confirm_high_value=true) after that second yes.'
      : 'The user has not replied since the preview. Show the preview summary, ask "Shall I place this order?" and wait for their reply. Do not call place_order in the same turn as preview_order.');
  }
  return parseResult(await client.callTool({ name: 'place_order', arguments: { ...args, confirm_high_value: rec.highValue ? args.confirm_high_value === true : false } }));
}