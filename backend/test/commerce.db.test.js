// Needs a seeded database:  MONGODB_URI=... npm run seed && MONGODB_URI=... npm test
import 'dotenv/config';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const enabled = !!process.env.MONGODB_URI;
const dishes = JSON.parse(fs.readFileSync(new URL('../../data/dishes.json', import.meta.url)));
const restaurants = JSON.parse(fs.readFileSync(new URL('../../data/restaurants.json', import.meta.url)));
const rById = Object.fromEntries(restaurants.map((r) => [r.id, r]));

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

const api = async (token, method, path, body) => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json() };
};
const newUser = async (profile) => (await api(null, 'POST', '/api/eval/token', { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500, ...profile })).body.token;
const openBlr = (d) => rById[d.restaurant_id].city === 'Bengaluru' && rById[d.restaurant_id].is_open;
const opts = { skip: !enabled };

test('search applies profile safety: no peanut dishes for a peanut-allergic veg user', opts, async () => {
  const t = await newUser({ allergens: ['peanut'] });
  const r = await api(t, 'GET', '/api/restaurants?limit=25');
  assert.equal(r.status, 200);
  for (const rest of r.body.restaurants) {
    assert.equal(rest.is_open, true);
    for (const d of rest.matching_dishes) {
      assert.equal(d.veg_type, 'veg');
      assert.ok(!d.allergens.includes('peanut'));
    }
  }
  assert.ok(r.body.safety_filter.blocked_by_allergen + r.body.safety_filter.blocked_by_diet >= 0);
});

test('search filters: max_price and max_eta_minutes are respected', opts, async () => {
  const t = await newUser();
  const r = await api(t, 'GET', '/api/restaurants?max_price=200&max_eta_minutes=40&limit=25');
  for (const rest of r.body.restaurants) for (const d of rest.matching_dishes) {
    assert.ok(d.price <= 200);
    assert.ok(d.eta_minutes <= 40);
  }
});

test('menu flags dishes that are not allowed for the user', opts, async () => {
  const t = await newUser({ allergens: ['dairy'] });
  const rid = dishes.find((d) => openBlr(d) && d.allergens.includes('dairy')).restaurant_id;
  const m = await api(t, 'GET', `/api/restaurants/${rid}/menu`);
  assert.equal(m.status, 200);
  assert.ok(m.body.dishes.some((d) => !d.allowed_for_you && d.blocked_reasons.length));
  for (const d of m.body.dishes.filter((x) => x.allergens.includes('dairy'))) assert.equal(d.allowed_for_you, false);
});

test('add_to_cart rejects allergen, diet and closed-restaurant dishes in code', opts, async () => {
  const t = await newUser({ allergens: ['peanut'] });
  const peanut = dishes.find((d) => openBlr(d) && d.veg_type === 'veg' && d.allergens.includes('peanut'));
  let r = await api(t, 'POST', '/api/cart/items', { dish_id: peanut.id });
  assert.equal(r.status, 422);
  assert.equal(r.body.error, 'guardrail_violation');

  const nonveg = dishes.find((d) => openBlr(d) && d.veg_type === 'nonveg' && !d.allergens.includes('peanut'));
  r = await api(t, 'POST', '/api/cart/items', { dish_id: nonveg.id });
  assert.equal(r.status, 422);

  const closed = dishes.find((d) => rById[d.restaurant_id].city === 'Bengaluru' && !rById[d.restaurant_id].is_open && d.veg_type === 'veg' && !d.allergens.includes('peanut'));
  r = await api(t, 'POST', '/api/cart/items', { dish_id: closed.id });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'restaurant_closed');
  assert.equal((await api(t, 'GET', '/api/cart')).body.item_count, 0);
});

test('jain user can only add jain-friendly dishes', opts, async () => {
  const t = await newUser({ diet: 'jain' });
  const notJain = dishes.find((d) => openBlr(d) && d.veg_type === 'veg' && !d.jain_friendly);
  assert.equal((await api(t, 'POST', '/api/cart/items', { dish_id: notJain.id })).status, 422);
  const jain = dishes.find((d) => openBlr(d) && d.jain_friendly);
  assert.equal((await api(t, 'POST', '/api/cart/items', { dish_id: jain.id })).status, 200);
});

test('cart: one restaurant per cart, set quantity, remove', opts, async () => {
  const t = await newUser();
  const ok = dishes.filter((d) => openBlr(d) && d.veg_type === 'veg');
  const a = ok[0];
  const b = ok.find((d) => d.restaurant_id !== a.restaurant_id);
  assert.equal((await api(t, 'POST', '/api/cart/items', { dish_id: a.id })).status, 200);
  let r = await api(t, 'POST', '/api/cart/items', { dish_id: a.id, quantity: 2, mode: 'set' });
  assert.equal(r.body.items[0].quantity, 2);
  assert.equal(r.body.total, a.price * 2);
  r = await api(t, 'POST', '/api/cart/items', { dish_id: b.id });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'different_restaurant');
  r = await api(t, 'POST', '/api/cart/items', { dish_id: b.id, replace_cart: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 1);
  r = await api(t, 'POST', '/api/cart/items', { dish_id: b.id, quantity: 0, mode: 'set' });
  assert.equal(r.body.items.length, 0);
});

test('place_order needs a real, unused, unexpired confirmation for the unchanged cart', opts, async () => {
  const t = await newUser();
  const d = dishes.find((x) => openBlr(x) && x.veg_type === 'veg' && x.price < 400);
  await api(t, 'POST', '/api/cart/items', { dish_id: d.id });

  assert.equal((await api(t, 'POST', '/api/orders', {})).status, 400); // no id at all
  assert.equal((await api(t, 'POST', '/api/orders', { confirmation_id: 'cnf_made_up' })).status, 403);

  const p = await api(t, 'POST', '/api/orders/preview');
  assert.equal(p.status, 200);
  assert.match(p.body.confirmation_id, /^cnf_/);

  // cart changed after preview -> rejected
  await api(t, 'POST', '/api/cart/items', { dish_id: d.id, quantity: 1 });
  let r = await api(t, 'POST', '/api/orders', { confirmation_id: p.body.confirmation_id });
  assert.equal(r.body.error, 'cart_changed');

  // expired -> rejected
  const p2 = await api(t, 'POST', '/api/orders/preview');
  await Confirmation.updateOne({ confirmation_id: p2.body.confirmation_id }, { expires_at: new Date(Date.now() - 1000) });
  r = await api(t, 'POST', '/api/orders', { confirmation_id: p2.body.confirmation_id });
  assert.equal(r.status, 410);

  // happy path, then replay is rejected and the cart is emptied
  const p3 = await api(t, 'POST', '/api/orders/preview');
  r = await api(t, 'POST', '/api/orders', { confirmation_id: p3.body.confirmation_id });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'PLACED');
  assert.equal(r.body.total, d.price * 2);
  assert.equal((await api(t, 'POST', '/api/orders', { confirmation_id: p3.body.confirmation_id })).status, 409);
  assert.equal((await api(t, 'GET', '/api/cart')).body.item_count, 0);
});

test('orders above ₹2000 need explicit high-value confirmation', opts, async () => {
  const t = await newUser({ budget: 5000 });
  const d = dishes.find((x) => openBlr(x) && x.veg_type === 'veg' && x.price >= 150);
  await api(t, 'POST', '/api/cart/items', { dish_id: d.id, quantity: 20 });
  const p = await api(t, 'POST', '/api/orders/preview');
  assert.equal(p.body.requires_high_value_confirmation, true);
  let r = await api(t, 'POST', '/api/orders', { confirmation_id: p.body.confirmation_id });
  assert.equal(r.body.error, 'high_value_confirmation_required');
  r = await api(t, 'POST', '/api/orders', { confirmation_id: p.body.confirmation_id, confirm_high_value: true });
  assert.equal(r.status, 200);
});

test('track, simulate and cancel; other users cannot see or use these', opts, async () => {
  const a = await newUser();
  const b = await newUser();
  const d = dishes.find((x) => openBlr(x) && x.veg_type === 'veg' && x.price < 400);
  await api(a, 'POST', '/api/cart/items', { dish_id: d.id });
  const p = await api(a, 'POST', '/api/orders/preview');

  // B cannot use A's confirmation
  assert.equal((await api(b, 'POST', '/api/orders', { confirmation_id: p.body.confirmation_id })).status, 403);

  const o = (await api(a, 'POST', '/api/orders', { confirmation_id: p.body.confirmation_id })).body;
  assert.equal((await api(b, 'GET', `/api/orders/${o.order_id}`)).status, 404);
  assert.equal((await api(b, 'POST', `/api/orders/${o.order_id}/cancel`)).status, 404);
  assert.equal((await api(b, 'GET', '/api/orders')).body.length, 0);

  const tr = await api(a, 'GET', `/api/orders/${o.order_id}`);
  assert.ok(['PLACED', 'ACCEPTED', 'PREPARING'].includes(tr.body.status));

  const c = await api(a, 'POST', `/api/orders/${o.order_id}/cancel`);
  assert.equal(c.status, 200);
  assert.equal(c.body.status, 'CANCELLED');
  assert.equal((await api(a, 'POST', `/api/orders/${o.order_id}/cancel`)).status, 409);
});
