// Needs MONGODB_URI (seeded). Covers preference memory and the live tracking stream against the real DB.
import 'dotenv/config';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const enabled = !!process.env.MONGODB_URI;
const dishes = JSON.parse(fs.readFileSync(new URL('../../data/dishes.json', import.meta.url)));
const restaurants = JSON.parse(fs.readFileSync(new URL('../../data/restaurants.json', import.meta.url)));
const rById = Object.fromEntries(restaurants.map((r) => [r.id, r]));
const opts = { skip: !enabled };

let server, base, db;
before(async () => {
  if (!enabled) return;
  process.env.JWT_SECRET ||= 'test-secret';
  const { createApp } = await import('../src/app.js');
  db = await import('../src/db.js');
  await db.connectDb();
  server = createApp({ streamOptions: { intervalMs: 150 } }).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (!enabled) return;
  server.close();
  await db.disconnectDb();
});

const api = async (token, method, path, body) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const newUser = async () => (await api(null, 'POST', '/api/eval/token', { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 900 })).body.token;
const dish = () => dishes.find((d) => rById[d.restaurant_id].city === 'Bengaluru' && rById[d.restaurant_id].is_open && d.price < 300);

async function placeOne(token, d) {
  assert.equal((await api(token, 'POST', '/api/cart/items', { dish_id: d.id, quantity: 1 })).status, 200);
  const prev = await api(token, 'POST', '/api/orders/preview', {});
  assert.equal(prev.status, 200);
  const placed = await api(token, 'POST', '/api/orders', { confirmation_id: prev.body.confirmation_id });
  assert.equal(placed.status, 200, JSON.stringify(placed.body));
  return placed.body;
}

test('preference memory reflects past orders', opts, async () => {
  const { getPreferences } = await import('../src/lib/preferences.js');
  const { userFromToken } = await import('../src/lib/auth.js');
  const t = await newUser();
  const user = await userFromToken(t);
  assert.equal((await getPreferences(user)).order_count, 0);
  const d = dish();
  await placeOne(t, d);
  const p = await getPreferences(user);
  assert.equal(p.order_count, 1);
  assert.equal(p.favourite_dishes[0].dish_id, d.id);
  assert.equal(p.last_order.total, d.price);
});

test('live stream pushes a status change for a new order', opts, async () => {
  const t = await newUser();
  const ac = new AbortController();
  const res = await fetch(`${base}/api/orders/stream`, { headers: { authorization: `Bearer ${t}` }, signal: ac.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const events = [];
  const pump = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) { const b = buf.slice(0, i); buf = buf.slice(i + 2); if (b.startsWith('data:')) events.push(JSON.parse(b.slice(5))); }
      }
    } catch { /* aborted */ }
  })();
  await new Promise((r) => setTimeout(r, 400));
  const order = await placeOne(t, dish());
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !events.some((e) => e.type === 'order' && e.order.order_id === order.order_id)) await new Promise((r) => setTimeout(r, 100));
  ac.abort();
  await pump;
  assert.equal(events[0].type, 'ready');
  const ev = events.find((e) => e.type === 'order' && e.order.order_id === order.order_id);
  assert.ok(ev, 'no order event received: ' + JSON.stringify(events));
  assert.equal(ev.previous_status, null);
});

test('editing the profile: diet change prunes forbidden cart items, city change recomputes coordinates', opts, async () => {
  const t = await newUser(); // nonveg, Bengaluru
  const nv = dishes.find((d) => d.veg_type === 'nonveg' && rById[d.restaurant_id].city === 'Bengaluru' && rById[d.restaurant_id].is_open);
  assert.equal((await api(t, 'POST', '/api/cart/items', { dish_id: nv.id, quantity: 1 })).status, 200);
  const before = (await api(t, 'GET', '/api/me')).body.user.address;
  const r = await api(t, 'PUT', '/api/me', { diet: 'veg', allergens: ['peanut'], budget: 150, address: { city: 'Mumbai' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.diet, 'veg');
  assert.deepEqual(r.body.user.allergens, ['peanut']);
  assert.equal(r.body.user.budget, 150);
  assert.equal(r.body.user.address.city, 'Mumbai');
  assert.notEqual(r.body.user.address.lat, before.lat);
  assert.deepEqual(r.body.cart_items_removed, [nv.name]);
  assert.equal((await api(t, 'GET', '/api/cart')).body.item_count, 0);
});
