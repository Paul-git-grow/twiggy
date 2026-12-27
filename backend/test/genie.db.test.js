// Genie over HTTP (SSE) with a scripted model but the REAL service and database.
import 'dotenv/config';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const enabled = !!process.env.MONGODB_URI;
const dishes = JSON.parse(fs.readFileSync(new URL('../../data/dishes.json', import.meta.url)));
const restaurants = JSON.parse(fs.readFileSync(new URL('../../data/restaurants.json', import.meta.url)));
const rById = Object.fromEntries(restaurants.map((r) => [r.id, r]));

let server, base, db;
let script = [];
before(async () => {
  if (!enabled) return;
  process.env.JWT_SECRET ||= 'test-secret';
  const { createApp } = await import('../src/app.js');
  db = await import('../src/db.js');
  await db.connectDb();
  const llmFactory = () => { let i = 0; return { async *stream() { for (const e of script[i++] ?? [{ type: 'text', delta: 'done' }]) yield e; } }; };
  server = createApp({ genieOptions: { llmFactory } }).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { if (!enabled) return; server.close(); await db.disconnectDb(); });

const token = async (p) => (await (await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500, ...p }) })).json()).token;
async function chat(tok, messages) {
  const r = await fetch(`${base}/api/genie/chat`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: JSON.stringify({ messages }) });
  if (!r.ok) return { status: r.status, events: [] };
  const text = await r.text();
  return { status: r.status, events: text.split('\n\n').filter(Boolean).map((b) => JSON.parse(b.replace(/^data: /, ''))) };
}
const call = (name, args, id) => [{ type: 'tool_calls', calls: [{ id, name, arguments: JSON.stringify(args) }] }];
const opts = { skip: !enabled };

test('chat endpoint needs auth and a user message', opts, async () => {
  assert.equal((await chat('bad', [{ role: 'user', content: 'hi' }])).status, 401);
  assert.equal((await chat(await token(), [])).status, 400);
});

test('agent path: real search output passes MCP schema validation; allergen dish is refused by the server', opts, async () => {
  const peanut = dishes.find((d) => rById[d.restaurant_id].city === 'Bengaluru' && rById[d.restaurant_id].is_open && d.veg_type === 'veg' && d.allergens.includes('peanut'));
  script = [call('search_restaurants', { veg_only: true, max_price: 300 }, 's1'), [{ type: 'text', delta: 'found' }]];
  const t = await token({ allergens: ['peanut'] });
  const a = await chat(t, [{ role: 'user', content: 'veg under 300' }]);
  const sr = a.events.find((e) => e.type === 'tool_result');
  assert.equal(sr.ok, true);
  assert.ok(sr.data.restaurants.length > 0);

  script = [call('add_to_cart', { dish_id: peanut.id }, 'a1'), [{ type: 'text', delta: 'cannot' }]];
  const b = await chat(t, [{ role: 'user', content: 'add the peanut one' }]);
  const ar = b.events.find((e) => e.type === 'tool_result');
  assert.equal(ar.ok, false);
  assert.equal(ar.data.error, 'guardrail_violation');
});

test('agent path: preview, then a user reply, then place_order succeeds', opts, async () => {
  const d = dishes.find((x) => rById[x.restaurant_id].city === 'Bengaluru' && rById[x.restaurant_id].is_open && x.veg_type === 'veg' && x.price < 400);
  const t = await token();
  script = [call('add_to_cart', { dish_id: d.id }, 'a1'), call('preview_order', {}, 'p1'), [{ type: 'text', delta: 'Shall I place this order?' }]];
  const turn1 = await chat(t, [{ role: 'user', content: 'order it' }]);
  const id = turn1.events.find((e) => e.name === 'preview_order' && e.type === 'tool_result').data.confirmation_id;
  const hist = turn1.events.find((e) => e.type === 'history').messages;

  // (same-turn refusal is covered without a DB in genie.test.js)
  script = [call('place_order', { confirmation_id: id }, 'o2'), [{ type: 'text', delta: 'Placed' }]];
  const yes = await chat(t, [{ role: 'user', content: 'order it' }, ...hist, { role: 'user', content: 'yes' }]);
  const placed = yes.events.find((e) => e.name === 'place_order' && e.type === 'tool_result');
  assert.equal(placed.ok, true);
  assert.equal(placed.data.status, 'PLACED');
});
