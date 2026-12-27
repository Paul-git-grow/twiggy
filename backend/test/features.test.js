process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createOrderWatcher } from '../src/lib/orderStream.js';
import { preferencesPrompt, getPreferences } from '../src/lib/preferences.js';
import { buildSystemPrompt, istNow } from '../src/genie/prompt.js';
import { createApp } from '../src/app.js';

const user = { _id: 'u1', diet: 'veg', allergens: ['peanut'], budget: 400, address: { city: 'Pune' } };
const order = (id, status) => ({ order_id: id, status });

test('order watcher: silent on first pass, pushes changes and new orders only', async () => {
  let current = [order('o1', 'PLACED')];
  const events = [];
  const w = createOrderWatcher({ user, service: { recentOrders: async () => current }, emit: (e) => events.push(e) });
  await w.tick();
  assert.deepEqual(events, []); // existing state is not replayed
  await w.tick();
  assert.deepEqual(events, []); // unchanged
  current = [order('o1', 'ACCEPTED')];
  await w.tick();
  assert.equal(events.length, 1);
  assert.equal(events[0].order.status, 'ACCEPTED');
  assert.equal(events[0].previous_status, 'PLACED');
  current = [order('o2', 'PLACED'), order('o1', 'ACCEPTED')];
  await w.tick();
  assert.equal(events.at(-1).order.order_id, 'o2');
  assert.equal(events.at(-1).previous_status, null);
  assert.equal(events.length, 2);
});

test('order watcher: a failing service emits an error event and keeps running', async () => {
  let fail = true;
  const events = [];
  const w = createOrderWatcher({ user, service: { recentOrders: async () => { if (fail) throw new Error('db'); return [order('o1', 'PLACED')]; } }, emit: (e) => events.push(e) });
  await w.tick();
  assert.equal(events[0].type, 'error');
  fail = false;
  await w.tick(); // primes
  await w.tick();
  assert.equal(events.length, 1);
});

test('order watcher start() emits ready and stop() clears the timer', async () => {
  const events = [];
  const w = createOrderWatcher({ user, service: { recentOrders: async () => [] }, emit: (e) => events.push(e), intervalMs: 5 });
  w.start();
  await new Promise((r) => setTimeout(r, 30));
  w.stop();
  assert.equal(events[0].type, 'ready');
});

test('GET /api/orders/stream requires auth', async () => {
  const srv = http.createServer(createApp());
  await new Promise((r) => srv.listen(0, r));
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/orders/stream`);
    assert.equal(res.status, 401);
  } finally { srv.close(); }
});

test('preferences prompt: empty history adds nothing, history lists favourites as data', () => {
  assert.equal(preferencesPrompt({ order_count: 0 }), '');
  const text = preferencesPrompt({
    order_count: 3, avg_order_total: 280,
    favourite_dishes: [{ dish_id: 'D0001', name: 'Paneer Tikka', restaurant_id: 'R001', restaurant_name: 'Spice Hub', price: 250, times_ordered: 3 }],
    favourite_restaurants: [], last_order: { restaurant: 'Spice Hub', items: ['1x Paneer Tikka'], total: 250 },
  });
  assert.match(text, /Paneer Tikka \(D0001/);
  assert.match(text, /my usual/);
  assert.match(text, /server still checks/);
});

test('getPreferences without a DB connection degrades to empty', async () => {
  const p = await getPreferences(user);
  assert.equal(p.order_count, 0);
});

test('system prompt carries IST time-of-day, memory and the language rules', () => {
  assert.equal(istNow(new Date('2026-12-26T14:30:00Z')).meal, 'dinner time'); // 20:00 IST
  assert.equal(istNow(new Date('2026-12-26T06:30:00Z')).meal, 'lunch time'); // 12:00 IST
  assert.equal(istNow(new Date('2026-12-26T03:00:00Z')).meal, 'breakfast time'); // 08:30 IST
  assert.equal(istNow(new Date('2026-12-26T21:00:00Z')).meal, 'late night'); // 02:30 IST
  const p = buildSystemPrompt(user, { prefsText: '\nPAST ORDERS (memory)', now: new Date('2026-12-26T14:30:00Z') });
  assert.match(p, /dinner time/);
  assert.match(p, /PAST ORDERS/);
  assert.match(p, /Hinglish/);
  assert.match(p, /Tanglish/);
  assert.match(p, /ONE clarifying question/); // time-of-day must not replace the ask rule
  assert.doesNotMatch(buildSystemPrompt(user), /PAST ORDERS/);
});
