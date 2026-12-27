// MCP protocol tests that need no database: a real MCP client talks to our /mcp endpoint,
// with auth and the commerce service replaced by fakes.
process.env.NODE_ENV = 'test';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { DomainError } from '../src/lib/errors.js';

const users = { 'tok-a': { _id: 'a', diet: 'veg' }, 'tok-b': { _id: 'b', diet: 'nonveg' } };
const calls = [];
const cart = { restaurant: null, items: [], item_count: 0, total: 0, requires_high_value_confirmation: false };
const service = {
  searchRestaurants: async (u, a) => { calls.push(['search', u._id, a]); return { city: 'Pune', total_matches: 0, restaurants: [], safety_filter: { diet: u.diet, allergens: [], blocked_by_allergen: 0, blocked_by_diet: 0 } }; },
  getMenu: async () => { throw new DomainError('restaurant_not_found', 'No restaurant R999', 404); },
  addToCart: async (u, a) => { calls.push(['add', u._id, a]); throw new DomainError('guardrail_violation', 'contains peanut', 422); },
  viewCart: async (u) => { calls.push(['view', u._id]); return cart; },
  previewOrder: async () => cart,
  placeOrder: async (u, id) => { calls.push(['place', u._id, id]); throw new DomainError('invalid_confirmation', 'Unknown confirmation_id', 403); },
  trackOrder: async () => { throw new DomainError('order_not_found', 'none', 404); },
  cancelOrder: async () => { throw new DomainError('order_not_found', 'none', 404); },
};

let server, url;
before(() => {
  server = createApp({ mcpOptions: { authenticate: async (t) => users[t] || null, service } }).listen(0);
  url = new URL(`http://127.0.0.1:${server.address().port}/mcp`);
});
after(() => server.close());

async function connect(token) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(url, token ? { requestInit: { headers: { authorization: `Bearer ${token}` } } } : {}));
  return client;
}

test('no token / bad token -> 401 with WWW-Authenticate', async () => {
  for (const h of [{}, { authorization: 'Bearer nope' }]) {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...h }, body: '{}' });
    assert.equal(r.status, 401);
    assert.match(r.headers.get('www-authenticate'), /Bearer/);
  }
});

test('GET and DELETE are 405 (stateless server)', async () => {
  assert.equal((await fetch(url, { method: 'GET' })).status, 405);
  assert.equal((await fetch(url, { method: 'DELETE' })).status, 405);
});

test('lists exactly the 8 contract tools, each with input and output schema', async () => {
  const c = await connect('tok-a');
  const { tools } = await c.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart',
  ]);
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object', t.name);
    assert.equal(t.outputSchema?.type, 'object', `${t.name} needs an outputSchema`);
  }
  const place = tools.find((t) => t.name === 'place_order');
  assert.deepEqual(place.inputSchema.required, ['confirmation_id']);
  await c.close();
});

test('structured output is returned and validated; user comes from the token, never from args', async () => {
  const a = await connect('tok-a');
  const b = await connect('tok-b');
  const r = await a.callTool({ name: 'search_restaurants', arguments: { max_price: 300, veg_only: true } });
  assert.equal(r.isError, undefined);
  assert.equal(r.structuredContent.safety_filter.diet, 'veg');
  await b.callTool({ name: 'view_cart', arguments: { user_id: 'a' } }).catch(() => {});
  assert.deepEqual(calls.at(-1), ['view', 'b']);
  await a.close(); await b.close();
});

test('invalid arguments are rejected before reaching the service', async () => {
  const c = await connect('tok-a');
  const before = calls.length;
  for (const args of [{ dish_id: 'pizza' }, { dish_id: 'D0001', quantity: 999 }, {}]) {
    const r = await c.callTool({ name: 'add_to_cart', arguments: args }).catch((e) => ({ isError: true, thrown: e }));
    assert.equal(r.isError, true);
  }
  assert.equal(calls.length, before);
  await c.close();
});

test('place_order without confirmation_id never reaches the service', async () => {
  const c = await connect('tok-a');
  const before = calls.length;
  const r = await c.callTool({ name: 'place_order', arguments: {} }).catch((e) => ({ isError: true, thrown: e }));
  assert.equal(r.isError, true);
  assert.equal(calls.length, before);
  await c.close();
});

test('domain errors come back as readable tool errors with a code', async () => {
  const c = await connect('tok-a');
  const r = await c.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001' } });
  assert.equal(r.isError, true);
  assert.equal(JSON.parse(r.content[0].text).error, 'guardrail_violation');
  const p = await c.callTool({ name: 'place_order', arguments: { confirmation_id: 'cnf_fake' } });
  assert.equal(JSON.parse(p.content[0].text).error, 'invalid_confirmation');
  await c.close();
});
