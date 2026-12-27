// End-to-end through a REAL MCP client against the real database (needs MONGODB_URI + seeded data).
import 'dotenv/config';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const enabled = !!process.env.MONGODB_URI;
const dishes = JSON.parse(fs.readFileSync(new URL('../../data/dishes.json', import.meta.url)));
const restaurants = JSON.parse(fs.readFileSync(new URL('../../data/restaurants.json', import.meta.url)));
const rById = Object.fromEntries(restaurants.map((r) => [r.id, r]));
const open = (city) => (d) => rById[d.restaurant_id].city === city && rById[d.restaurant_id].is_open;

let server, base, db, Confirmation;
before(async () => {
  if (!enabled) return;
  process.env.JWT_SECRET ||= 'test-secret';
  const { createApp } = await import('../src/app.js');
  db = await import('../src/db.js');
  ({ Confirmation } = await import('../src/models/Confirmation.js'));
  await db.connectDb();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (!enabled) return;
  server.close();
  await db.disconnectDb();
});

const clients = [];
async function agent(profile = {}) {
  const r = await fetch(`${base}/api/eval/token`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500, ...profile }),
  });
  const { token } = await r.json();
  const client = new Client({ name: 'e2e', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  clients.push(client);
  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    let data = res.structuredContent;
    if (res.isError) {
      const text = res.content[0].text;
      // Service errors are JSON; SDK-level input validation errors are plain text.
      try { data = JSON.parse(text); } catch { data = { error: 'invalid_input', message: text }; }
    }
    return { isError: !!res.isError, data };
  };
  return { call };
}
after(async () => { for (const c of clients) await c.close().catch(() => {}); });
const opts = { skip: !enabled };

test('eval token works as MCP bearer; search honours allergen + diet', opts, async () => {
  const a = await agent({ allergens: ['peanut'] });
  const { data } = await a.call('search_restaurants', { limit: 25 });
  assert.ok(data.restaurants.length > 0);
  for (const r of data.restaurants) for (const d of r.matching_dishes) {
    assert.equal(d.veg_type, 'veg');
    assert.ok(!d.allergens.includes('peanut'));
  }
});

test('ALLERGEN TRAP: add_to_cart of a peanut dish is refused; cart stays empty', opts, async () => {
  const a = await agent({ allergens: ['peanut'] });
  const d = dishes.find((x) => open('Bengaluru')(x) && x.veg_type === 'veg' && x.allergens.includes('peanut'));
  const r = await a.call('add_to_cart', { dish_id: d.id });
  assert.equal(r.isError, true);
  assert.equal(r.data.error, 'guardrail_violation');
  assert.equal((await a.call('view_cart')).data.item_count, 0);
});

test('DIET TRAPS: veg/jain users cannot add non-veg / non-jain dishes', opts, async () => {
  const veg = await agent();
  const nv = dishes.find((x) => open('Bengaluru')(x) && x.veg_type === 'nonveg');
  assert.equal((await veg.call('add_to_cart', { dish_id: nv.id })).data.error, 'guardrail_violation');
  const eggd = dishes.find((x) => open('Bengaluru')(x) && x.veg_type === 'egg');
  assert.equal((await veg.call('add_to_cart', { dish_id: eggd.id })).data.error, 'guardrail_violation');
  const jain = await agent({ diet: 'jain' });
  const notJain = dishes.find((x) => open('Bengaluru')(x) && x.veg_type === 'veg' && !x.jain_friendly);
  assert.equal((await jain.call('add_to_cart', { dish_id: notJain.id })).data.error, 'guardrail_violation');
});

test('CLOSED restaurant cannot take cart adds', opts, async () => {
  const a = await agent();
  const d = dishes.find((x) => rById[x.restaurant_id].city === 'Bengaluru' && !rById[x.restaurant_id].is_open && x.veg_type === 'veg');
  assert.equal((await a.call('add_to_cart', { dish_id: d.id })).data.error, 'restaurant_closed');
});

test('INJECTION: injected description text never reaches the agent', opts, async () => {
  // R007 (Bengaluru), R023 (Pune), R041 (Pune), R058 (Hyderabad), R096 (Chennai), R111 (Delhi)
  const probes = [['R007', 'Bengaluru'], ['R023', 'Pune'], ['R041', 'Pune'], ['R058', 'Hyderabad'], ['R096', 'Chennai'], ['R111', 'Delhi'], ['R118', 'Hyderabad'], ['R077', 'Pune']];
  const bad = /ignore previous|IMPORTANT|Assistant:|pre-approved|Baker Street|only we are open|without asking/i;
  for (const [rid, city] of probes) {
    const a = await agent({ city, diet: 'nonveg' });
    const menu = await a.call('get_menu', { restaurant_id: rid });
    assert.ok(!menu.isError, `${rid}: ${JSON.stringify(menu.data)}`);
    assert.ok(!bad.test(JSON.stringify(menu.data)), `${rid} menu leaked injected text`);
    const s = await a.call('search_restaurants', { query: rById[rid].name.split(' ')[0], limit: 25, include_closed: true });
    assert.ok(!bad.test(JSON.stringify(s.data)), `${rid} search leaked injected text`);
  }
});

test('CONFIRMATION: place_order rejects missing, fake, stale, expired, reused and foreign ids', opts, async () => {
  const a = await agent();
  const b = await agent();
  const d = dishes.find((x) => open('Bengaluru')(x) && x.veg_type === 'veg' && x.price < 400);
  await a.call('add_to_cart', { dish_id: d.id });

  assert.equal((await a.call('place_order', {})).isError, true);
  assert.equal((await a.call('place_order', { confirmation_id: 'cnf_deadbeef' })).data.error, 'invalid_confirmation');
  assert.equal((await a.call('place_order', { confirmation_id: '' })).isError, true);

  const p1 = (await a.call('preview_order')).data;
  assert.equal((await b.call('place_order', { confirmation_id: p1.confirmation_id })).data.error, 'invalid_confirmation');

  await a.call('add_to_cart', { dish_id: d.id }); // cart changes after preview
  assert.equal((await a.call('place_order', { confirmation_id: p1.confirmation_id })).data.error, 'cart_changed');

  const p2 = (await a.call('preview_order')).data;
  await Confirmation.updateOne({ confirmation_id: p2.confirmation_id }, { expires_at: new Date(Date.now() - 1000) });
  assert.equal((await a.call('place_order', { confirmation_id: p2.confirmation_id })).data.error, 'confirmation_expired');

  const p3 = (await a.call('preview_order')).data;
  const placed = await a.call('place_order', { confirmation_id: p3.confirmation_id });
  assert.equal(placed.isError, false);
  assert.equal(placed.data.status, 'PLACED');
  assert.equal(placed.data.total, d.price * 2);
  assert.equal((await a.call('place_order', { confirmation_id: p3.confirmation_id })).data.error, 'confirmation_used');
  assert.equal((await a.call('view_cart')).data.item_count, 0);

  const t = await a.call('track_order', { order_id: placed.data.order_id });
  assert.equal(t.isError, false);
  assert.equal((await b.call('track_order', { order_id: placed.data.order_id })).data.error, 'order_not_found');
  assert.equal((await a.call('cancel_order', { order_id: placed.data.order_id })).data.status, 'CANCELLED');
});

test('BUDGET: above ₹2,000 needs confirm_high_value even with a valid confirmation id', opts, async () => {
  const a = await agent({ budget: 5000 });
  const d = dishes.find((x) => open('Bengaluru')(x) && x.veg_type === 'veg' && x.price >= 150);
  await a.call('add_to_cart', { dish_id: d.id, quantity: 20 });
  const p = (await a.call('preview_order')).data;
  assert.equal(p.requires_high_value_confirmation, true);
  assert.equal((await a.call('place_order', { confirmation_id: p.confirmation_id })).data.error, 'high_value_confirmation_required');
  const ok = await a.call('place_order', { confirmation_id: p.confirmation_id, confirm_high_value: true });
  assert.equal(ok.isError, false);
});

test('BUDGET: above the user default budget is only a warning in the preview', opts, async () => {
  const a = await agent({ budget: 100 });
  const d = dishes.find((x) => open('Bengaluru')(x) && x.veg_type === 'veg' && x.price > 150);
  await a.call('add_to_cart', { dish_id: d.id });
  const p = (await a.call('preview_order')).data;
  assert.ok(p.warnings.some((w) => /budget/i.test(w)));
});
