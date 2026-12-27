// Request-validation tests (no database needed) plus a full DB flow when MONGODB_URI is set.
process.env.NODE_ENV = 'test';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

let server, base;
before(async () => {
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (p, body, headers = {}) =>
  fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('eval token rejects a bad diet', async () => {
  const r = await post('/api/eval/token', { diet: 'carnivore', allergens: [], city: 'Pune', budget: 500 });
  assert.equal(r.status, 400);
});

test('eval token rejects an unknown city', async () => {
  const r = await post('/api/eval/token', { diet: 'veg', allergens: [], city: 'Atlantis', budget: 500 });
  assert.equal(r.status, 400);
});

test('signup validates email and password length', async () => {
  const r = await post('/api/auth/signup', { email: 'nope', password: 'short' });
  assert.equal(r.status, 400);
});

test('protected routes need a bearer token', async () => {
  assert.equal((await fetch(base + '/api/me')).status, 401);
  assert.equal((await fetch(base + '/api/me', { headers: { authorization: 'Bearer garbage' } })).status, 401);
});

test('malformed JSON gives 400, unknown route 404', async () => {
  const r = await fetch(base + '/api/eval/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(r.status, 400);
  assert.equal((await fetch(base + '/nope')).status, 404);
});

test('DB flow: eval token -> profile, signup/login, isolation', { skip: !process.env.MONGODB_URI }, async () => {
  const { connectDb, disconnectDb } = await import('../src/db.js');
  await connectDb();
  try {
    const t = await (await post('/api/eval/token', { diet: 'jain', allergens: ['Peanuts'], city: 'mumbai', budget: 350 })).json();
    assert.ok(t.token);
    const me = await (await fetch(base + '/api/me', { headers: { authorization: `Bearer ${t.token}` } })).json();
    assert.equal(me.user.diet, 'jain');
    assert.deepEqual(me.user.allergens, ['peanut']);
    assert.equal(me.user.address.city, 'Mumbai');
    assert.equal(me.user.budget, 350);
    assert.equal(me.user.passwordHash, undefined);

    const email = `t${Date.now()}@example.com`;
    const su = await post('/api/auth/signup', { email, password: 'password123', diet: 'veg', allergens: ['soy'], address: { city: 'Delhi' } });
    assert.equal(su.status, 201);
    assert.equal((await post('/api/auth/signup', { email, password: 'password123' })).status, 409);
    assert.equal((await post('/api/auth/login', { email, password: 'wrongpass1' })).status, 401);
    const login = await (await post('/api/auth/login', { email, password: 'password123' })).json();
    const me2 = await (await fetch(base + '/api/me', { headers: { authorization: `Bearer ${login.token}` } })).json();
    assert.notEqual(me2.user.id, me.user.id);
    assert.equal(me2.user.address.lat, 28.6139);
  } finally {
    await disconnectDb();
  }
});
